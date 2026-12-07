/**
 * COD cash hand-over by delivery partners.
 *
 * One settlement path for both ways a rider can hand over COD cash:
 *   - online: rider pays through Razorpay from the COD Cash page; the orders
 *     are reconciled only after Razorpay confirms the payment (client verify
 *     or webhook, whichever comes first);
 *   - cash: rider gives cash to the admin, who records it from the admin
 *     Cash Collection page.
 *
 * Both go through settleRiderCodCash(), which reconciles the rider's pending
 * COD orders oldest first (reconcileCodCash: rider cashInHand down, admin
 * wallet up, order codPendingAmount down) and writes one "Cash Settlement"
 * Transaction for the admin history page.
 */

import crypto from "crypto";
import mongoose from "mongoose";
import Order from "../../models/order.js";
import Delivery from "../../models/delivery.js";
import Transaction from "../../models/transaction.js";
import Notification from "../../models/notification.js";
import Admin from "../../models/admin.js";
import CodRemittance, { COD_REMITTANCE_STATUS } from "../../models/codRemittance.js";
import { reconcileCodCash } from "./orderFinanceService.js";
import { RazorpayAdapter } from "../payment/providers/razorpay.adapter.js";
import { buildKey, invalidate } from "../cacheService.js";
import { roundCurrency } from "../../utils/money.js";
import logger from "../logger.js";

function svcErr(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function toObjectId(rawId, message = "Invalid delivery partner id") {
  if (rawId == null || !mongoose.Types.ObjectId.isValid(String(rawId))) {
    throw svcErr(message, 400);
  }
  return new mongoose.Types.ObjectId(String(rawId));
}

/**
 * Collected-but-not-handed-over COD orders of a rider, oldest first.
 * Orders the rider is handing to their outlet (codSellerSettlement set) are
 * not payable to the admin. `sellerId` limits it to one outlet's orders.
 */
export async function getRiderPendingCodOrders(deliveryBoyId, { sellerId = null } = {}) {
  return Order.find({
    deliveryBoy: deliveryBoyId,
    ...(sellerId ? { seller: sellerId } : {}),
    "codSellerSettlement.status": { $exists: false },
    paymentMode: "COD",
    status: { $ne: "cancelled" },
    orderStatus: { $ne: "cancelled" },
    "financeFlags.codMarkedCollected": true,
    "paymentBreakdown.codPendingAmount": { $gt: 0 },
  })
    .select("orderId paymentBreakdown.codPendingAmount")
    .sort({ createdAt: 1 })
    .lean();
}

export async function getRiderPendingCodTotal(deliveryBoyId, opts = {}) {
  const orders = await getRiderPendingCodOrders(deliveryBoyId, opts);
  return roundCurrency(
    orders.reduce((sum, o) => sum + Number(o?.paymentBreakdown?.codPendingAmount || 0), 0),
  );
}

async function invalidateRiderCaches(deliveryBoyId) {
  const id = String(deliveryBoyId);
  await Promise.all([
    invalidate(buildKey("delivery", "codSummary", id)),
    invalidate(buildKey("delivery", "stats", id)),
  ]).catch((error) => {
    logger.warn("COD cache invalidation failed", { deliveryBoyId: id, error: error.message });
  });
}

/**
 * Reconcile up to `amount` of the rider's pending COD, oldest order first.
 * With allowPartial, an amount above what is pending settles what it can and
 * reports the rest as `unsettled` (used for a payment already taken).
 */
export async function settleRiderCodCash({
  deliveryBoyId,
  amount,
  actorId = null,
  source,
  method,
  reference,
  allowPartial = false,
  extraMeta = {},
  sellerId = null,
}) {
  const riderId = toObjectId(deliveryBoyId);
  const requested = roundCurrency(amount);
  if (!Number.isFinite(requested) || requested <= 0) {
    throw svcErr("Enter a valid amount");
  }

  const orders = await getRiderPendingCodOrders(riderId, { sellerId });
  const totalAvailable = roundCurrency(
    orders.reduce((sum, o) => sum + Number(o?.paymentBreakdown?.codPendingAmount || 0), 0),
  );
  if (!allowPartial) {
    if (totalAvailable <= 0) {
      throw svcErr("No collected COD cash is pending for this delivery partner.");
    }
    if (requested > totalAvailable) {
      throw svcErr(`Only ${String.fromCharCode(8377)}${totalAvailable.toLocaleString()} COD cash is pending.`);
    }
  }

  const settledOrders = [];
  let remaining = requested;
  let totalSettled = 0;
  for (const order of orders) {
    if (remaining <= 0) break;
    const pending = roundCurrency(order?.paymentBreakdown?.codPendingAmount || 0);
    if (pending <= 0) continue;
    const settleAmount = roundCurrency(Math.min(pending, remaining));
    await reconcileCodCash(order._id, settleAmount, riderId, {
      actorId,
      metadata: { source, method, reference },
    });
    totalSettled = roundCurrency(totalSettled + settleAmount);
    remaining = roundCurrency(remaining - settleAmount);
    settledOrders.push({ orderId: order.orderId, amount: settleAmount });
  }

  let transaction = null;
  if (totalSettled > 0) {
    transaction = await Transaction.create({
      user: riderId,
      userModel: "Delivery",
      type: "Cash Settlement",
      amount: -Math.abs(totalSettled),
      status: "Settled",
      reference,
      notes: `Method: ${method}`,
      meta: { source, orders: settledOrders.map((o) => o.orderId), ...extraMeta },
    });
  }

  await invalidateRiderCaches(riderId);
  await notifySellersCashWentToAdmin(settledOrders);

  return {
    totalSettled,
    unsettled: roundCurrency(Math.max(remaining, 0)),
    settledOrders,
    transaction,
  };
}

const rupees = (n) => `\u20B9${roundCurrency(n || 0).toLocaleString("en-IN")}`;
const orderList = (orders) => orders.map((o) => `#${o.orderId}`).join(", ");

/**
 * Tell each outlet that the cash of its orders went to the admin (online or
 * by hand), so it knows its share now comes from the admin as a payout.
 * Never fails the settlement: the money is already reconciled.
 */
async function notifySellersCashWentToAdmin(settledOrders) {
  if (!settledOrders.length) return;
  try {
    const docs = await Order.find({ orderId: { $in: settledOrders.map((o) => o.orderId) } })
      .select("orderId seller paymentBreakdown.sellerPayoutTotal")
      .lean();
    const bySeller = new Map();
    for (const doc of docs) {
      if (!doc.seller) continue;
      const key = String(doc.seller);
      const entry = bySeller.get(key) || { seller: doc.seller, orders: [], cash: 0, share: 0 };
      entry.orders.push(doc);
      entry.cash += settledOrders.find((o) => o.orderId === doc.orderId)?.amount || 0;
      entry.share += Number(doc.paymentBreakdown?.sellerPayoutTotal || 0);
      bySeller.set(key, entry);
    }
    for (const entry of bySeller.values()) {
      await Notification.create({
        recipient: entry.seller,
        recipientModel: "Seller",
        title: "COD cash paid to admin",
        message: `The delivery partner paid ${rupees(entry.cash)} COD cash of ${orderList(entry.orders)} to the admin. Your share ${rupees(entry.share)} will come from the admin.`,
        type: "payment",
        data: { orders: entry.orders.map((o) => o.orderId) },
      });
    }
  } catch (error) {
    logger.warn("Seller notification for COD cash paid to admin failed", { error: error.message });
  }
}

/** Tell the admins that a delivery partner paid COD cash online. */
async function notifyAdminsRiderPaidOnline(riderId, result) {
  if (!(result.totalSettled > 0)) return;
  try {
    const [rider, admins] = await Promise.all([
      Delivery.findById(riderId).select("name phone").lean(),
      Admin.find({}).select("_id").lean(),
    ]);
    const who = rider?.name || rider?.phone || "A delivery partner";
    await Notification.insertMany(
      admins.map((admin) => ({
        userId: admin._id,
        recipient: admin._id,
        recipientModel: "Admin",
        title: "COD cash paid online",
        message: `${who} paid ${rupees(result.totalSettled)} COD cash online for ${orderList(result.settledOrders)}.`,
        body: `${who} paid ${rupees(result.totalSettled)} COD cash online.`,
        type: "payment",
        data: { deliveryBoyId: String(riderId), orders: result.settledOrders.map((o) => o.orderId) },
      })),
    );
  } catch (error) {
    logger.warn("Admin notification for online COD payment failed", { error: error.message });
  }
}

/* ---------------- Online (Razorpay) hand-over by the rider ---------------- */

export async function createCodRemittanceOrder({ deliveryBoyId, amount, sellerId = null }) {
  const riderId = toObjectId(deliveryBoyId);
  // Optional: pay only one outlet's orders online instead of handing it the cash.
  const sellerObjId = sellerId ? toObjectId(sellerId, "Invalid outlet id") : null;
  const requested = roundCurrency(amount);
  if (!Number.isFinite(requested) || requested < 1) {
    throw svcErr("Enter an amount of at least ₹1");
  }

  // An earlier checkout may have been paid while its verify never reached us
  // (network / gateway error). Settle it first so the rider is not asked to
  // pay the same cash twice.
  const recovered = await settleUnverifiedRemittances(riderId);
  if (recovered.settledAmount > 0) {
    return { alreadyPaid: true, totalSubmitted: recovered.settledAmount };
  }

  const totalAvailable = await getRiderPendingCodTotal(riderId, { sellerId: sellerObjId });
  if (totalAvailable <= 0) {
    throw svcErr("No collected COD cash is ready to pay yet.");
  }
  if (requested > totalAvailable) {
    throw svcErr(`You can pay up to ${String.fromCharCode(8377)}${totalAvailable.toLocaleString()}`);
  }

  const provider = new RazorpayAdapter();
  const receipt = `CODR-${String(riderId).slice(-6)}-${Date.now()}`;
  const { gatewayResponse } = await provider.initiatePayment({
    merchantOrderId: receipt,
    amountPaise: Math.round(requested * 100),
  });

  const remittance = await CodRemittance.create({
    deliveryBoy: riderId,
    seller: sellerObjId,
    amount: requested,
    gatewayOrderId: gatewayResponse.id,
  });

  return {
    remittanceId: remittance._id,
    key: process.env.RAZORPAY_KEY_ID,
    gatewayOrderId: gatewayResponse.id,
    amountPaise: gatewayResponse.amount,
    currency: gatewayResponse.currency || "INR",
  };
}

/**
 * Paise captured on a Razorpay order (0 when not paid) and the payment id.
 * A gateway error becomes a 502 with a plain message: Razorpay's own status
 * code (e.g. 429) is never passed through to the rider.
 */
async function fetchCapturedPaise(gatewayOrderId) {
  let status;
  try {
    status = await new RazorpayAdapter().getPaymentStatus({ merchantOrderId: gatewayOrderId });
  } catch (error) {
    logger.warn("Razorpay status check failed for rider COD payment", {
      gatewayOrderId,
      error: error?.error?.description || error?.message,
      statusCode: error?.statusCode,
    });
    throw svcErr(
      "Could not confirm the payment with Razorpay right now. If money was deducted, tap Pay Online again in a minute: it will be picked up, not charged twice.",
      502,
    );
  }
  const captured = status?.state === "captured" || status?.state === "paid";
  return {
    paidPaise: captured ? Number(status?.gatewayResponse?.amount_paid || 0) : 0,
    paymentId: captured ? status?.transactionId || null : null,
  };
}

const UNVERIFIED_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Settle this rider's recent checkouts that were paid but never verified.
 * Runs before a new checkout is opened. Returns the amount settled now.
 */
export async function settleUnverifiedRemittances(deliveryBoyId) {
  const riderId = toObjectId(deliveryBoyId);
  const open = await CodRemittance.find({
    deliveryBoy: riderId,
    status: COD_REMITTANCE_STATUS.CREATED,
    createdAt: { $gte: new Date(Date.now() - UNVERIFIED_LOOKBACK_MS) },
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .lean();

  let settledAmount = 0;
  for (const remittance of open) {
    const { paidPaise, paymentId } = await fetchCapturedPaise(remittance.gatewayOrderId);
    if (paidPaise <= 0) continue;
    const result = await settleConfirmedCodRemittance({
      gatewayOrderId: remittance.gatewayOrderId,
      gatewayPaymentId: paymentId,
      confirmedBy: "recheck",
    });
    settledAmount = roundCurrency(settledAmount + Number(result?.settledAmount ?? remittance.amount ?? 0));
  }
  return { settledAmount };
}

function isValidCheckoutSignature(gatewayOrderId, gatewayPaymentId, signature) {
  const secret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
  if (!secret || !signature) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${gatewayOrderId}|${gatewayPaymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Settle a remittance whose payment is confirmed. Safe to call from both the
 * client verify and the webhook: only the first caller claims it.
 */
export async function settleConfirmedCodRemittance({ gatewayOrderId, gatewayPaymentId, confirmedBy }) {
  const claimed = await CodRemittance.findOneAndUpdate(
    { gatewayOrderId, status: COD_REMITTANCE_STATUS.CREATED },
    {
      $set: {
        status: COD_REMITTANCE_STATUS.SETTLING,
        gatewayPaymentId: gatewayPaymentId || null,
        confirmedBy,
      },
    },
    { new: true },
  );
  if (!claimed) {
    // Already settled (or being settled) by the other path.
    return CodRemittance.findOne({ gatewayOrderId }).lean();
  }

  try {
    const result = await settleRiderCodCash({
      deliveryBoyId: claimed.deliveryBoy,
      amount: claimed.amount,
      actorId: claimed.deliveryBoy,
      source: "delivery_cod_razorpay",
      method: "Razorpay (online)",
      reference: `CSH-SET-RZP-${gatewayOrderId}`,
      allowPartial: true,
      sellerId: claimed.seller || null,
      extraMeta: { gatewayOrderId, gatewayPaymentId: gatewayPaymentId || null },
    });

    await notifyAdminsRiderPaidOnline(claimed.deliveryBoy, result);

    const needsReview = result.unsettled > 0;
    if (needsReview) {
      logger.error("COD remittance paid more than pending COD; refund the extra manually", {
        gatewayOrderId,
        deliveryBoyId: String(claimed.deliveryBoy),
        unsettled: result.unsettled,
      });
    }

    return CodRemittance.findByIdAndUpdate(
      claimed._id,
      {
        $set: {
          status: needsReview ? COD_REMITTANCE_STATUS.NEEDS_REVIEW : COD_REMITTANCE_STATUS.SETTLED,
          settledAmount: result.totalSettled,
          unsettledAmount: result.unsettled,
          settledOrders: result.settledOrders,
          settledAt: new Date(),
        },
      },
      { new: true },
    ).lean();
  } catch (error) {
    // Money is taken but the orders are not reconciled: leave it in
    // SETTLING with the reason so it shows up for a manual fix.
    await CodRemittance.updateOne(
      { _id: claimed._id },
      { $set: { failureReason: error.message } },
    );
    logger.error("COD remittance settlement failed after payment", {
      gatewayOrderId,
      error: error.message,
    });
    throw error;
  }
}

export async function verifyCodRemittance({
  deliveryBoyId,
  razorpay_order_id: gatewayOrderId,
  razorpay_payment_id: gatewayPaymentId,
  razorpay_signature: signature,
}) {
  const riderId = toObjectId(deliveryBoyId);
  if (!gatewayOrderId || !gatewayPaymentId || !signature) {
    throw svcErr("Missing payment details");
  }

  const remittance = await CodRemittance.findOne({ gatewayOrderId }).lean();
  if (!remittance || String(remittance.deliveryBoy) !== String(riderId)) {
    throw svcErr("Payment not found", 404);
  }
  if (!isValidCheckoutSignature(gatewayOrderId, gatewayPaymentId, signature)) {
    throw svcErr("Payment verification failed", 400);
  }

  // Signature proves the checkout result came from Razorpay; still confirm
  // with Razorpay that the money was captured before reconciling.
  const { paidPaise } = await fetchCapturedPaise(gatewayOrderId);
  if (paidPaise < Math.round(remittance.amount * 100)) {
    throw svcErr("Payment is not confirmed yet. If money was deducted it will update automatically.", 409);
  }

  return settleConfirmedCodRemittance({
    gatewayOrderId,
    gatewayPaymentId,
    confirmedBy: "client_verify",
  });
}

/* ---------------- Cash hand-over recorded by the admin ---------------- */

export async function settleRiderCashByAdmin({ riderId, amount, method, actorId }) {
  const rider = await Delivery.findById(toObjectId(riderId)).select("_id").lean();
  if (!rider) return null;

  const result = await settleRiderCodCash({
    deliveryBoyId: rider._id,
    amount,
    actorId,
    source: "admin_cash_collection",
    method: method || "Cash",
    reference: `CSH-SET-${rider._id}-${Date.now()}`,
  });

  await Notification.create({
    recipient: rider._id,
    recipientModel: "Delivery",
    title: "Cash Settled",
    message: `Admin has collected ₹${result.totalSettled} cash from you. Your balance is updated.`,
    type: "payment",
    data: { transactionId: result.transaction?._id },
  });

  return result;
}
