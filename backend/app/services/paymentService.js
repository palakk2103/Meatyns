import crypto from "crypto";
import mongoose from "mongoose";

import Order from "../models/order.js";
import CheckoutGroup from "../models/checkoutGroup.js";
import Payment from "../models/payment.js";
import PaymentWebhookEvent from "../models/paymentWebhookEvent.js";
import LedgerEntry from "../models/ledgerEntry.js";
import { ORDER_PAYMENT_STATUS, LEDGER_TRANSACTION_TYPE, OWNER_TYPE } from "../constants/finance.js";
import Transaction from "../models/transaction.js";
import { creditWallet } from "./finance/walletService.js";
import {
  PAYMENT_EVENT_SOURCE,
  PAYMENT_STATUS,
  canTransitionPaymentStatus,
} from "../constants/payment.js";
import { handleOnlineOrderFinance } from "./finance/orderFinanceService.js";
import { DEFAULT_SELLER_TIMEOUT_MS, WORKFLOW_STATUS } from "../constants/orderWorkflow.js";
import { getEffectiveSellerTimeoutMs } from "./workflow/sellerTimeoutConfig.js";
import { afterPlaceOrderV2 } from "./orderWorkflowService.js";
import { releaseReservedStockForOrder } from "./stockService.js";
import { emitNotificationEvent } from "../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../modules/notifications/notification.constants.js";
import logger from "./logger.js";
import { getActivePaymentProvider } from "./payment/providerRegistry.js";
import { trackServerPurchase } from "./meta/metaCapiService.js";

const MAX_MERCHANT_ORDER_ID_LENGTH = 63;

function sanitizeGatewayPayload(payload = {}) {
  return {
    merchantOrderId: payload.merchantOrderId,
    transactionId: payload.transactionId,
    amount: payload.amount,
    state: payload.state,
    responseCode: payload.responseCode,
    paymentMode: payload.paymentMode,
    meta: payload.meta || {},
  };
}

function sanitizeMerchantOrderIdPart(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function buildGatewayMerchantOrderId(publicOrderRef, attemptCount = 1) {
  const normalizedBase = sanitizeMerchantOrderIdPart(publicOrderRef) || "ORDER";
  const suffix = `-A${Math.max(1, Number(attemptCount) || 1)}`;
  const maxBaseLength = MAX_MERCHANT_ORDER_ID_LENGTH - suffix.length;
  const truncatedBase = normalizedBase.slice(0, Math.max(1, maxBaseLength));
  return `${truncatedBase}${suffix}`;
}

function toOrderLookup(orderRef) {
  if (!orderRef) return null;
  const trimmed = String(orderRef).trim();
  if (!trimmed) return null;
  if (mongoose.Types.ObjectId.isValid(trimmed)) {
    return {
      $or: [{ _id: new mongoose.Types.ObjectId(trimmed) }, { orderId: trimmed }],
    };
  }
  return { orderId: trimmed };
}

function extractCheckoutGroupId(orderRef) {
  const trimmed = String(orderRef || "").trim().toUpperCase();
  if (!trimmed) return null;
  if (trimmed.startsWith("CHK-") || trimmed.startsWith("CG-")) {
    return trimmed;
  }
  return null;
}

export async function resolvePaymentTarget(orderRef) {
  const checkoutGroupId = extractCheckoutGroupId(orderRef);
  if (checkoutGroupId) {
    const checkoutGroup = await CheckoutGroup.findOne({ checkoutGroupId }).lean();
    if (!checkoutGroup) {
      const err = new Error("Checkout group not found");
      err.statusCode = 404;
      throw err;
    }
    let orders = await Order.find({ checkoutGroupId })
      .sort({ checkoutGroupIndex: 1, createdAt: 1 });

    if (orders.length === 0) {
      const fallbackClauses = [];
      if (Array.isArray(checkoutGroup.orderIds) && checkoutGroup.orderIds.length > 0) {
        fallbackClauses.push({ _id: { $in: checkoutGroup.orderIds } });
      }
      if (Array.isArray(checkoutGroup.publicOrderIds) && checkoutGroup.publicOrderIds.length > 0) {
        fallbackClauses.push({ orderId: { $in: checkoutGroup.publicOrderIds } });
      }

      if (fallbackClauses.length > 0) {
        orders = await Order.find({ $or: fallbackClauses })
          .sort({ checkoutGroupIndex: 1, createdAt: 1 });
      }
    }

    if (orders.length === 0) {
      const err = new Error("Checkout group has no orders");
      err.statusCode = 404;
      throw err;
    }
    return {
      checkoutGroupId,
      checkoutGroup,
      orders,
      primaryOrder: orders[0],
      publicOrderRef: checkoutGroupId,
    };
  }

  const query = toOrderLookup(orderRef);
  if (!query) {
    const err = new Error("orderRef is required");
    err.statusCode = 400;
    throw err;
  }

  const order = await Order.findOne(query);
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  if (order.checkoutGroupId) {
    const orders = await Order.find({ checkoutGroupId: order.checkoutGroupId })
      .sort({ checkoutGroupIndex: 1, createdAt: 1 });
    const checkoutGroup = await CheckoutGroup.findOne({
      checkoutGroupId: order.checkoutGroupId,
    }).lean();
    return {
      checkoutGroupId: order.checkoutGroupId,
      checkoutGroup,
      orders: orders.length > 0 ? orders : [order],
      primaryOrder: order,
      publicOrderRef: order.checkoutGroupId,
    };
  }

  return {
    checkoutGroupId: null,
    checkoutGroup: null,
    orders: [order],
    primaryOrder: order,
    publicOrderRef: order.orderId,
  };
}

export function validatePaymentEligibility(target, userId) {
  if (!target?.orders?.length) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  for (const order of target.orders) {
    if (String(order.customer) !== String(userId)) {
      const err = new Error("You are not allowed to pay for this order");
      err.statusCode = 403;
      throw err;
    }
    if (order.paymentMode !== "ONLINE") {
      const err = new Error("Payment is allowed only for ONLINE orders");
      err.statusCode = 400;
      throw err;
    }
    if (
      order.status === "cancelled" ||
      order.workflowStatus === WORKFLOW_STATUS.CANCELLED ||
      order.status === "delivered" ||
      order.workflowStatus === WORKFLOW_STATUS.DELIVERED
    ) {
      const err = new Error("Payment is not allowed for this checkout state");
      err.statusCode = 409;
      throw err;
    }
    if (order.paymentStatus === ORDER_PAYMENT_STATUS.PAID) {
      const err = new Error("Order is already paid");
      err.statusCode = 409;
      throw err;
    }
    if (order.paymentStatus === ORDER_PAYMENT_STATUS.REFUNDED) {
      const err = new Error("Order payment has already been refunded");
      err.statusCode = 409;
      throw err;
    }
  }
}

export function getPayableAmountPaise(target) {
  const amountRupees = target.orders.reduce(
    (sum, order) =>
      sum + Number(order?.paymentBreakdown?.grandTotal ?? order?.pricing?.total ?? 0),
    0,
  );
  if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
    const err = new Error("Unable to determine payable amount for this checkout");
    err.statusCode = 400;
    throw err;
  }
  return Math.round(amountRupees * 100);
}


function paymentStatusToOrderPaymentStatus(status) {
  if (status === PAYMENT_STATUS.CAPTURED) return ORDER_PAYMENT_STATUS.PAID;
  if (status === PAYMENT_STATUS.FAILED) return ORDER_PAYMENT_STATUS.FAILED;
  if (status === PAYMENT_STATUS.REFUNDED) return ORDER_PAYMENT_STATUS.REFUNDED;
  return ORDER_PAYMENT_STATUS.CREATED;
}

export async function transitionPaymentState(payment, {
  nextStatus,
  source,
  reason = "",
  gatewayPaymentId = null,
  rawGatewayResponse = null,
}) {
  const currentStatus = payment.status || PAYMENT_STATUS.CREATED;
  if (currentStatus === nextStatus) {
    if (gatewayPaymentId && !payment.gatewayPaymentId) {
      payment.gatewayPaymentId = gatewayPaymentId;
    }
    if (rawGatewayResponse) {
      payment.rawGatewayResponse = {
        ...(payment.rawGatewayResponse || {}),
        ...sanitizeGatewayPayload(rawGatewayResponse),
      };
    }
    await payment.save();
    return payment;
  }

  if (!canTransitionPaymentStatus(currentStatus, nextStatus)) {
    const err = new Error(`Invalid payment transition ${currentStatus} -> ${nextStatus}`);
    err.statusCode = 409;
    throw err;
  }

  payment.status = nextStatus;
  if (gatewayPaymentId) payment.gatewayPaymentId = gatewayPaymentId;
  if (rawGatewayResponse) {
    payment.rawGatewayResponse = {
      ...(payment.rawGatewayResponse || {}),
      ...sanitizeGatewayPayload(rawGatewayResponse),
    };
  }
  payment.statusHistory.push({
    fromStatus: currentStatus,
    toStatus: nextStatus,
    source,
    reason,
    changedAt: new Date(),
  });
  if (nextStatus === PAYMENT_STATUS.CAPTURED) {
    payment.capturedAt = new Date();
  } else if (nextStatus === PAYMENT_STATUS.FAILED) {
    payment.failedAt = new Date();
    payment.failureReason = reason || payment.failureReason;
  } else if (nextStatus === PAYMENT_STATUS.REFUNDED) {
    payment.refundedAt = new Date();
  }
  await payment.save();
  return payment;
}

async function moveOrderToSellerPendingAfterPayment(orderId) {
  const now = new Date();
  const sellerTimeoutMs = await getEffectiveSellerTimeoutMs();
  const sellerPendingUntil = new Date(now.getTime() + sellerTimeoutMs);
  const updatedOrder = await Order.findOneAndUpdate(
    {
      _id: orderId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.CREATED,
      paymentMode: "ONLINE",
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
        sellerAcceptanceTimeoutMs: sellerTimeoutMs,
        sellerPendingExpiresAt: sellerPendingUntil,
        expiresAt: sellerPendingUntil,
      },
    },
    { new: true },
  );
  if (updatedOrder) {
    void afterPlaceOrderV2(updatedOrder).catch((error) => {
      logger.warn("afterPlaceOrderV2 failed", {
        scope: "moveOrderToSellerPendingAfterPayment",
        orderId: updatedOrder.orderId,
        orderObjectId: updatedOrder._id?.toString?.(),
        error: error.message,
      });
    });
  }
}

async function getRelatedOrdersForPayment(payment) {
  if (Array.isArray(payment.orderIds) && payment.orderIds.length > 0) {
    return Order.find({ _id: { $in: payment.orderIds } })
      .sort({ checkoutGroupIndex: 1, createdAt: 1 });
  }
  if (payment.checkoutGroupId) {
    return Order.find({ checkoutGroupId: payment.checkoutGroupId })
      .sort({ checkoutGroupIndex: 1, createdAt: 1 });
  }
  if (payment.order) {
    const order = await Order.findById(payment.order);
    return order ? [order] : [];
  }
  return [];
}

async function updateCheckoutGroupPaymentStatus(checkoutGroupId, nextStatus) {
  if (!checkoutGroupId) return;
  if (nextStatus === PAYMENT_STATUS.CAPTURED) {
    await CheckoutGroup.updateOne(
      { checkoutGroupId },
      {
        $set: {
          status: "PAID",
          paymentStatus: ORDER_PAYMENT_STATUS.PAID,
          "stockReservation.status": "COMMITTED",
        },
      },
    );
    return;
  }
  if (nextStatus === PAYMENT_STATUS.FAILED || nextStatus === PAYMENT_STATUS.CANCELLED) {
    await CheckoutGroup.updateOne(
      { checkoutGroupId },
      {
        $set: {
          status: "CANCELLED",
          paymentStatus: ORDER_PAYMENT_STATUS.FAILED,
          "stockReservation.status": "RELEASED",
          "stockReservation.releasedAt": new Date(),
        },
      },
    );
    return;
  }
  if (nextStatus === PAYMENT_STATUS.REFUNDED) {
    await CheckoutGroup.updateOne(
      { checkoutGroupId },
      {
        $set: {
          paymentStatus: ORDER_PAYMENT_STATUS.REFUNDED,
          status: "CANCELLED",
        },
      },
    );
  }
}

/**
 * Atomically claim a one-time side effect for a payment. Returns true only
 * for the first caller, so duplicate webhooks / client verifies skip it.
 */
async function claimPaymentSideEffect(paymentId, key) {
  const result = await Payment.updateOne(
    { _id: paymentId, sideEffectsApplied: { $ne: key } },
    { $addToSet: { sideEffectsApplied: key } },
  );
  return result.modifiedCount === 1;
}

function isOrderCancelled(order) {
  return order.status === "cancelled" || order.workflowStatus === WORKFLOW_STATUS.CANCELLED;
}

export async function handleOrderSideEffectsFromPaymentStatus(payment, nextStatus, reason) {
  if (payment.paymentType === "WALLET_RECHARGE") {
    if (nextStatus === PAYMENT_STATUS.CAPTURED) {
      const idempotencyKey = `WLT-RECH-${payment.gatewayOrderId}`;
      const existingLedger = await LedgerEntry.findOne({ idempotencyKey });
      if (existingLedger) {
        logger.info("Wallet recharge already credited; skipping duplicate", { gatewayOrderId: payment.gatewayOrderId });
        return;
      }

      try {
        await creditWallet({
          ownerType: OWNER_TYPE.CUSTOMER,
          ownerId: payment.customer,
          amount: payment.amount / 100,
          bucket: "available",
          ledgerType: LEDGER_TRANSACTION_TYPE.WALLET_RECHARGE,
          ledgerReference: payment.gatewayOrderId,
          ledgerDescription: "Wallet recharge via Razorpay",
          idempotencyKey,
        });
      } catch (error) {
        // Webhook and client verify raced: the other one already credited
        // (unique idempotencyKey). Treat as success, not an error.
        if (error?.code === 11000) {
          logger.info("Wallet recharge credited concurrently; skipping duplicate", { gatewayOrderId: payment.gatewayOrderId });
          return;
        }
        throw error;
      }

      await Transaction.create([{
        user: payment.customer,
        userModel: "User",
        type: "Wallet Recharge",
        amount: payment.amount / 100,
        status: "Settled",
        reference: payment.gatewayOrderId,
        meta: { paymentId: payment._id }
      }]);
    }
    return;
  }

  const orders = await getRelatedOrdersForPayment(payment);
  if (!orders.length) return;

  if (nextStatus === PAYMENT_STATUS.CAPTURED) {
    const liveOrders = orders.filter((order) => !isOrderCancelled(order));
    const cancelledOrders = orders.filter((order) => isOrderCancelled(order));

    // Payment arrived after (some of) the orders were already cancelled,
    // e.g. by the payment-timeout job. Refund that part automatically
    // instead of keeping the customer's money.
    if (cancelledOrders.length > 0 && (await claimPaymentSideEffect(payment._id, "LATE_CAPTURE_REFUND"))) {
      const refundRupees = liveOrders.length === 0
        ? null // full refund
        : cancelledOrders.reduce(
            (sum, order) => sum + Number(order?.paymentBreakdown?.grandTotal ?? order?.pricing?.total ?? 0),
            0,
          );
      try {
        await initiateRazorpayRefund({
          paymentId: payment._id.toString(),
          amount: refundRupees,
          reason: "Payment received after order was cancelled",
        });
      } catch (error) {
        logger.error("Auto-refund for late capture failed; needs manual refund", {
          paymentId: payment._id.toString(),
          gatewayOrderId: payment.gatewayOrderId,
          error: error.message,
        });
      }
    }

    if (liveOrders.length === 0) return;

    // Finance + workflow steps are idempotent; notifications and purchase
    // tracking must only fire once per payment.
    const shouldNotify = await claimPaymentSideEffect(payment._id, "CAPTURED_NOTIFY");
    for (const order of liveOrders) {
      await handleOnlineOrderFinance(order._id, {
        actorId: null,
        transactionId: payment.gatewayPaymentId || "",
        metadata: {
          paymentId: payment._id.toString(),
          checkoutGroupId: payment.checkoutGroupId || null,
        },
      });
      await moveOrderToSellerPendingAfterPayment(order._id);
      if (!shouldNotify) continue;
      emitNotificationEvent(NOTIFICATION_EVENTS.PAYMENT_SUCCESS, {
        orderId: order.orderId,
        checkoutGroupId: payment.checkoutGroupId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
      });

      emitNotificationEvent(NOTIFICATION_EVENTS.NEW_ORDER, {
        orderId: order.orderId,
        sellerId: order.seller,
      });

      trackServerPurchase(order, { _id: order.customer }, null);
    }
    await updateCheckoutGroupPaymentStatus(payment.checkoutGroupId, nextStatus);
    return;
  }

  if (nextStatus === PAYMENT_STATUS.FAILED) {
    // A failed attempt does NOT cancel the order: Razorpay lets the customer
    // retry, and the payment-timeout job (orderAutoCancelJob) cancels the
    // order and releases stock if it is never paid.
    await Order.updateMany(
      {
        _id: { $in: orders.map((order) => order._id) },
        paymentStatus: { $ne: ORDER_PAYMENT_STATUS.PAID },
      },
      { $set: { paymentStatus: ORDER_PAYMENT_STATUS.FAILED } },
    );
    return;
  }

  if (nextStatus === PAYMENT_STATUS.CANCELLED) {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      for (const order of orders) {
        const orderForUpdate = await Order.findById(order._id, null, { session });
        if (
          orderForUpdate &&
          orderForUpdate.workflowStatus === WORKFLOW_STATUS.CREATED &&
          orderForUpdate.status !== "cancelled"
        ) {
          await releaseReservedStockForOrder(orderForUpdate, {
            session,
            reason: reason || "Payment failed",
          });
          orderForUpdate.status = "cancelled";
          orderForUpdate.orderStatus = "cancelled";
          orderForUpdate.workflowStatus = WORKFLOW_STATUS.CANCELLED;
          orderForUpdate.cancelledBy = "system";
          orderForUpdate.cancelReason = reason || "Payment failed";
          orderForUpdate.paymentStatus = ORDER_PAYMENT_STATUS.FAILED;
          await orderForUpdate.save({ session });
        }
      }
      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction();
      throw error;
    } finally {
      session.endSession();
    }
    await updateCheckoutGroupPaymentStatus(payment.checkoutGroupId, nextStatus);
    for (const order of orders) {
      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
        orderId: order.orderId,
        checkoutGroupId: payment.checkoutGroupId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
        customerMessage: "Order was cancelled because payment failed.",
        sellerMessage: `Order #${order.orderId} was cancelled because payment failed.`,
      });
    }
    return;
  }

  if (nextStatus === PAYMENT_STATUS.REFUNDED) {
    await Order.updateMany(
      { _id: { $in: orders.map((order) => order._id) } },
      {
        $set: {
          paymentStatus: ORDER_PAYMENT_STATUS.REFUNDED,
          "payment.status": "refunded",
        },
      },
    );
    await updateCheckoutGroupPaymentStatus(payment.checkoutGroupId, nextStatus);
    if (!(await claimPaymentSideEffect(payment._id, "REFUNDED_NOTIFY"))) return;
    for (const order of orders) {
      emitNotificationEvent(NOTIFICATION_EVENTS.REFUND_COMPLETED, {
        orderId: order.orderId,
        checkoutGroupId: payment.checkoutGroupId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
      });
    }
    return;
  }

  await Order.updateMany(
    { _id: { $in: orders.map((order) => order._id) } },
    {
      $set: {
        paymentStatus: paymentStatusToOrderPaymentStatus(nextStatus),
      },
    },
  );
}

export async function createPaymentOrderForOrderRef({
  orderRef,
  userId,
  idempotencyKey = null,
  correlationId = null,
}) {
  const target = await resolvePaymentTarget(orderRef);
  validatePaymentEligibility(target, userId);
  const primaryOrder = target.primaryOrder;
  const paymentScopeQuery = target.checkoutGroupId
    ? { checkoutGroupId: target.checkoutGroupId }
    : { order: primaryOrder._id };

  if (idempotencyKey) {
    const existingForKey = await Payment.findOne({
      ...paymentScopeQuery,
      idempotencyKey,
    });
    if (existingForKey) {
      return {
        payment: existingForKey,
        redirectUrl: existingForKey.rawGatewayResponse?.redirectUrl,
        duplicate: true,
      };
    }
  }

  const existingOpenPayment = await Payment.findOne({
    ...paymentScopeQuery,
    status: {
      $in: [PAYMENT_STATUS.CREATED, PAYMENT_STATUS.PENDING],
    },
  }).sort({ createdAt: -1 });

  if (existingOpenPayment && existingOpenPayment.rawGatewayResponse?.redirectUrl) {
    return {
      payment: existingOpenPayment,
      redirectUrl: existingOpenPayment.rawGatewayResponse.redirectUrl,
      duplicate: true,
    };
  }

  const amountPaise = getPayableAmountPaise(target);
  const currency = String(primaryOrder?.paymentBreakdown?.currency || "INR").toUpperCase();
  const attemptCount = (await Payment.countDocuments(paymentScopeQuery)) + 1;
  const merchantOrderId = buildGatewayMerchantOrderId(
    target.checkoutGroupId || target.publicOrderRef || crypto.randomUUID(),
    attemptCount,
  );

  const provider = getActivePaymentProvider();
  const redirectUrl = `${process.env.FRONTEND_URL}/payment-status?merchantOrderId=${merchantOrderId}`;

  const initResult = await provider.initiatePayment({
    merchantOrderId,
    amountPaise,
    redirectUrl,
  });

  const paymentData = {
    order: primaryOrder._id,
    orderIds: target.orders.map((order) => order._id),
    checkoutGroupId: target.checkoutGroupId || null,
    publicOrderId: target.publicOrderRef,
    customer: primaryOrder.customer,
    gatewayName: provider.providerName,
    gatewayOrderId: merchantOrderId,
    amount: amountPaise,
    currency,
    status: PAYMENT_STATUS.PENDING,
    attemptCount,
    idempotencyKey: idempotencyKey || undefined,
    correlationId,
    rawGatewayResponse: {
      redirectUrl: initResult.redirectUrl,
      merchantOrderId: merchantOrderId,
      amount: amountPaise,
    },
    statusHistory: [
      {
        fromStatus: PAYMENT_STATUS.CREATED,
        toStatus: PAYMENT_STATUS.PENDING,
        source: PAYMENT_EVENT_SOURCE.SYSTEM,
        reason: `${provider.providerName} checkout initiated`,
      },
    ],
  };

  const payment = await Payment.create(paymentData);

  logger.info("payment_order_created", {
    correlationId,
    publicOrderId: payment.publicOrderId,
    paymentId: payment._id.toString(),
    gatewayOrderId: payment.gatewayOrderId,
    amount: payment.amount,
    redirectUrl: initResult.redirectUrl,
    provider: provider.providerName,
  });

  return { payment, redirectUrl: initResult.redirectUrl, duplicate: false };
}

export async function verifyPaymentStatusInternal({
  merchantOrderId,
  userId,
  correlationId = null,
}) {
  const payment = await Payment.findOne({ gatewayOrderId: merchantOrderId });
  if (!payment) {
    const err = new Error("Payment attempt not found");
    err.statusCode = 404;
    throw err;
  }

  // Security check: only the owner or admin can verify
  if (userId && String(payment.customer) !== String(userId)) {
      const err = new Error("Not authorized to verify this payment");
      err.statusCode = 403;
      throw err;
  }

  const provider = getActivePaymentProvider();
  const statusResp = await provider.getPaymentStatus({ merchantOrderId });
  const nextStatus = provider.mapStatusToInternal(statusResp.state);

  logger.debug("verifyPaymentStatusInternal", {
    merchantOrderId,
    statusResp,
    nextStatus,
  });

  await transitionPaymentState(payment, {
    nextStatus,
    source: PAYMENT_EVENT_SOURCE.CLIENT_VERIFY,
    reason: `${provider.providerName} status check: ${statusResp.state}`,
    gatewayPaymentId: statusResp.transactionId,
    rawGatewayResponse: statusResp.gatewayResponse,
  });

  await handleOrderSideEffectsFromPaymentStatus(
    payment,
    nextStatus,
    statusResp.responseCode || statusResp.state,
  );

  payment.correlationId = correlationId || payment.correlationId;
  await payment.save();

  logger.info("payment_status_verified", {
    correlationId,
    merchantOrderId,
    status: nextStatus,
    provider: provider.providerName,
  });

  return {
    payment,
    status: nextStatus,
  };
}

export const verifyPhonePePaymentStatus = verifyPaymentStatusInternal;

export async function processPaymentWebhook({
  rawBody,
  authorization,
  signature,
  eventIdHeader = null,
  correlationId = null,
}) {
  const provider = getActivePaymentProvider();

  const isValid = await provider.validateWebhook({ rawBody, authorization, signature });
  if (!isValid) {
    const err = new Error("Invalid webhook signature");
    err.statusCode = 401;
    throw err;
  }

  const decoded = await provider.decodeWebhookPayload({ rawBody });

  const payloadHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(decoded.raw))
    .digest("hex");
  const eventId = String(
    eventIdHeader || decoded.eventId || `${provider.providerName}-${payloadHash}`,
  );
  const eventType = decoded.state || "unknown";

  try {
    await PaymentWebhookEvent.create({
      eventId,
      gatewayName: provider.providerName,
      eventType,
      payloadHash,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return { duplicate: true, accepted: true };
    }
    throw error;
  }

  try {
    return await applyWebhookEvent({ provider, decoded, eventId, correlationId });
  } catch (error) {
    // Un-record the event so Razorpay's retry is processed instead of
    // being swallowed as a duplicate.
    await PaymentWebhookEvent.deleteOne({ eventId }).catch(() => {});
    throw error;
  }
}

async function applyWebhookEvent({ provider, decoded, eventId, correlationId }) {
  const merchantOrderId = decoded.merchantOrderId;
  let payment = merchantOrderId ? await Payment.findOne({ gatewayOrderId: merchantOrderId }) : null;
  if (!payment && decoded.transactionId) {
    payment = await Payment.findOne({ gatewayPaymentId: decoded.transactionId });
  }

  if (!payment && merchantOrderId) {
    // Not a customer payment: maybe a delivery partner paying COD cash
    // online. Settle it here too in case the rider app closed before verify.
    const { default: CodRemittance } = await import("../models/codRemittance.js");
    const remittance = await CodRemittance.findOne({ gatewayOrderId: merchantOrderId }).lean();
    if (remittance) {
      if (provider.mapStatusToInternal(decoded.state) === PAYMENT_STATUS.CAPTURED) {
        const { settleConfirmedCodRemittance } = await import("./finance/codRemittanceService.js");
        await settleConfirmedCodRemittance({
          gatewayOrderId: merchantOrderId,
          gatewayPaymentId: decoded.transactionId,
          confirmedBy: "webhook",
        });
        return { accepted: true, codRemittance: true };
      }
      return { accepted: true, ignored: true, reason: "COD remittance not captured" };
    }

    // Or an outlet paying the admin's share of the COD cash it holds.
    const { handleSellerCodWebhook } = await import("./finance/sellerCodService.js");
    const isSellerCod = await handleSellerCodWebhook({
      gatewayOrderId: merchantOrderId,
      gatewayPaymentId: decoded.transactionId,
      captured: provider.mapStatusToInternal(decoded.state) === PAYMENT_STATUS.CAPTURED,
    });
    if (isSellerCod) return { accepted: true, sellerCod: true };
  }

  if (!payment) {
    logger.warn("Webhook payment attempt not found", { merchantOrderId, transactionId: decoded.transactionId });
    return { accepted: true, ignored: true, reason: "Payment attempt not found" };
  }

  const nextStatus = provider.mapStatusToInternal(decoded.state);

  if (decoded.refundId) {
    payment.gatewayRefundId = decoded.refundId;
    // Cumulative refunded amount in paise (prefer gateway's own total).
    const refundedPaise =
      decoded.amountRefunded != null
        ? Number(decoded.amountRefunded)
        : Math.round((payment.refundedAmount || 0) * 100) + Number(decoded.refundAmount || 0);
    payment.refundedAmount = Math.max(payment.refundedAmount || 0, refundedPaise / 100);

    // Partial refund (e.g. one unavailable item): record it but keep the
    // payment CAPTURED and the orders as they are.
    if (nextStatus === PAYMENT_STATUS.REFUNDED && refundedPaise < Number(payment.amount || 0)) {
      payment.statusHistory.push({
        fromStatus: payment.status,
        toStatus: payment.status,
        source: PAYMENT_EVENT_SOURCE.WEBHOOK,
        reason: `Partial refund recorded. Total refunded: ₹${payment.refundedAmount}`,
        changedAt: new Date(),
      });
      payment.correlationId = correlationId || payment.correlationId;
      await payment.save();
      await PaymentWebhookEvent.updateOne(
        { eventId },
        { $set: { payment: payment._id, publicOrderId: payment.publicOrderId } },
      );
      return {
        accepted: true,
        duplicate: false,
        partialRefund: true,
        paymentStatus: payment.status,
        publicOrderId: payment.publicOrderId,
      };
    }
  }

  if (!canTransitionPaymentStatus(payment.status || PAYMENT_STATUS.CREATED, nextStatus)) {
    // Out-of-order / stale event (e.g. payment.authorized arriving after
    // capture). Acknowledge it so Razorpay stops retrying, but change nothing.
    logger.info("Ignoring stale payment webhook", {
      eventId,
      gatewayOrderId: payment.gatewayOrderId,
      currentStatus: payment.status,
      eventStatus: nextStatus,
    });
    return { accepted: true, ignored: true, reason: "Stale event", paymentStatus: payment.status };
  }

  await transitionPaymentState(payment, {
    nextStatus,
    source: PAYMENT_EVENT_SOURCE.WEBHOOK,
    reason: `${provider.providerName} webhook: ${decoded.state}`,
    gatewayPaymentId: decoded.transactionId || payment.gatewayPaymentId,
    rawGatewayResponse: decoded.raw,
  });

  payment.correlationId = correlationId || payment.correlationId;
  await payment.save();

  await PaymentWebhookEvent.updateOne(
    { eventId },
    {
      $set: {
        payment: payment._id,
        publicOrderId: payment.publicOrderId,
      },
    },
  );

  await handleOrderSideEffectsFromPaymentStatus(
    payment,
    nextStatus,
    decoded.responseCode || decoded.state,
  );

  return {
    accepted: true,
    duplicate: false,
    paymentStatus: nextStatus,
    publicOrderId: payment.publicOrderId,
  };
}

export const processPhonePeWebhook = processPaymentWebhook;

export async function initiateRazorpayRefund({
  paymentId,
  amount = null,
  reason = "",
  adminId = null,
}) {
  const lookup = mongoose.Types.ObjectId.isValid(paymentId)
    ? { $or: [{ _id: paymentId }, { gatewayOrderId: paymentId }, { publicOrderId: paymentId }] }
    : { $or: [{ gatewayOrderId: paymentId }, { publicOrderId: paymentId }] };

  const payment = await Payment.findOne(lookup);
  if (!payment) {
    const err = new Error("Payment record not found");
    err.statusCode = 404;
    throw err;
  }

  if (payment.status !== PAYMENT_STATUS.CAPTURED && payment.status !== PAYMENT_STATUS.REFUNDED) {
    const err = new Error(`Refund cannot be initiated for payment with status ${payment.status}. Only captured payments are refundable.`);
    err.statusCode = 400;
    throw err;
  }

  const alreadyRefundedPaise = Math.round((payment.refundedAmount || 0) * 100);
  const maxRefundablePaise = payment.amount - alreadyRefundedPaise;

  if (maxRefundablePaise <= 0) {
    const err = new Error("This payment has already been fully refunded");
    err.statusCode = 400;
    throw err;
  }

  let refundPaise = maxRefundablePaise;
  if (amount !== null && amount !== undefined && !isNaN(amount)) {
    const requestedPaise = Math.round(Number(amount) * 100);
    if (requestedPaise <= 0) {
      const err = new Error("Refund amount must be greater than zero");
      err.statusCode = 400;
      throw err;
    }
    if (requestedPaise > maxRefundablePaise) {
      const err = new Error(`Requested refund amount exceeds refundable balance of ₹${(maxRefundablePaise / 100).toFixed(2)}`);
      err.statusCode = 400;
      throw err;
    }
    refundPaise = requestedPaise;
  }

  const provider = getActivePaymentProvider();

  let targetPaymentId = payment.gatewayPaymentId;
  if (!targetPaymentId) {
    try {
      const statusCheck = await provider.getPaymentStatus({ merchantOrderId: payment.gatewayOrderId });
      if (statusCheck?.transactionId) {
        targetPaymentId = statusCheck.transactionId;
        payment.gatewayPaymentId = targetPaymentId;
        await payment.save();
      }
    } catch (statusErr) {
      logger.warn("Could not retrieve gateway payment ID for refund", { error: statusErr.message });
    }
  }

  if (!targetPaymentId) {
    const err = new Error("Cannot issue refund: missing gateway transaction ID on payment record");
    err.statusCode = 400;
    throw err;
  }

  const receipt = `RFND-${payment.publicOrderId || payment._id}-${Date.now()}`.slice(0, 40);
  const refundResult = await provider.initiateRefund({
    paymentId: targetPaymentId,
    amountPaise: refundPaise,
    notes: {
      reason: reason || "Admin initiated refund",
      orderId: payment.publicOrderId || "",
      adminId: String(adminId || ""),
    },
    receipt,
  });

  const newlyRefundedTotalPaise = alreadyRefundedPaise + refundPaise;
  payment.refundedAmount = newlyRefundedTotalPaise / 100;
  payment.gatewayRefundId = refundResult.refundId;

  const isFullRefund = newlyRefundedTotalPaise >= payment.amount;

  if (isFullRefund) {
    await transitionPaymentState(payment, {
      nextStatus: PAYMENT_STATUS.REFUNDED,
      source: PAYMENT_EVENT_SOURCE.SYSTEM,
      reason: reason || "Full refund completed via Razorpay",
      gatewayPaymentId: targetPaymentId,
      rawGatewayResponse: refundResult.raw,
    });

    await handleOrderSideEffectsFromPaymentStatus(
      payment,
      PAYMENT_STATUS.REFUNDED,
      reason || "Refund issued",
    );
  } else {
    payment.statusHistory.push({
      fromStatus: payment.status,
      toStatus: payment.status,
      source: PAYMENT_EVENT_SOURCE.SYSTEM,
      reason: `Partial refund of ₹${(refundPaise / 100).toFixed(2)} issued. Total refunded: ₹${payment.refundedAmount}`,
      changedAt: new Date(),
    });
    await payment.save();
  }

  logger.info("razorpay_refund_initiated", {
    paymentId: payment._id.toString(),
    publicOrderId: payment.publicOrderId,
    gatewayRefundId: refundResult.refundId,
    refundAmount: refundPaise / 100,
    isFullRefund,
  });

  return {
    success: true,
    refund: refundResult,
    payment,
    isFullRefund,
  };
}

export async function verifyClientPaymentCallback(data) {
    return verifyPaymentStatusInternal({
        merchantOrderId: data.gatewayOrderId || data.merchantOrderId,
        userId: data.userId,
        correlationId: data.correlationId
    });
}
