import mongoose from "mongoose";
import Order from "../models/order.js";
import DeliveryAssignment from "../models/deliveryAssignment.js";
import OrderOtp from "../models/orderOtp.js";
import Seller from "../models/seller.js";
import Delivery from "../models/delivery.js";
import {
  clearOrderTracking,
  clearRiderPresence,
} from "./firebaseService.js";
import {
  WORKFLOW_STATUS,
  legacyStatusFromWorkflow,
  workflowFromLegacyStatus,
  DEFAULT_SELLER_TIMEOUT_MS,
  DEFAULT_DELIVERY_TIMEOUT_MS,
  NO_RIDER_CANCEL_MS,
  DEFAULT_RETURN_PICKUP_TIMEOUT_MS,
  RETURN_PICKUP_SEARCH_MAX_ATTEMPTS,
  INITIAL_RETURN_PICKUP_RADIUS_M,
  RETURN_PICKUP_RADIUS_MULTIPLIER,
} from "../constants/orderWorkflow.js";
import { compensateOrderCancellation } from "./orderCompensation.js";
import { getCustomerCancelWindow } from "./workflow/customerCancelWindow.js";
import { getRedisClient } from "../config/redis.js";
import {
  scheduleSellerTimeout,
  removeSellerTimeout,
  scheduleDeliveryTimeout,
  removeDeliveryTimeout,
  scheduleReturnPickupTimeout,
  removeReturnPickupTimeout,
} from "./workflow/jobSchedulerPort.js";
import {
  emitOrderStatusUpdate,
  emitToSeller,
  emitToDelivery,
  emitDeliveryBroadcastForSeller,
  emitReturnBroadcastForCustomer,
  emitToCustomer,
  emitToOrder,
  retractDeliveryBroadcastForOrder,
} from "./orderSocketEmitter.js";
import { distanceMeters } from "../utils/geoUtils.js";
import { applyDeliveredSettlement } from "./orderSettlement.js";
import { requireCanonicalOrderId } from "../utils/orderLookup.js";
import { emitNotificationEvent } from "../modules/notifications/notification.emitter.js";
import logger from "./logger.js";
import { NOTIFICATION_EVENTS } from "../modules/notifications/notification.constants.js";
import { resolveDeliveryModeForSeller } from "./thirdPartyDelivery/cityDeliveryConfigService.js";
import { isBeforePrepWindow, alertAdminsNoRider } from "./scheduledOrderService.js";

const DELIVERY_SEARCH_MAX_ATTEMPTS = () =>
  parseInt(process.env.DELIVERY_SEARCH_MAX_ATTEMPTS || "3", 10);

const DELIVERY_RADIUS_MULTIPLIER = () =>
  parseFloat(process.env.DELIVERY_RADIUS_MULTIPLIER || "1.5");
const INITIAL_DELIVERY_RADIUS_M = () =>
  parseInt(process.env.INITIAL_DELIVERY_RADIUS_METERS || "5000", 10);

/** Payload for `delivery:broadcast` + Notification.data — lets the app show a modal without relying on GET /available alone. */
function deliveryBroadcastPayloadFromOrder(order, extra = {}) {
  const seller =
    order.seller && typeof order.seller === "object" && order.seller !== null
      ? order.seller
      : null;
  const pickup = seller?.shopName || "Seller";
  const drop =
    typeof order.address?.address === "string" && order.address.address.trim()
      ? order.address.address.trim()
      : "Customer address";
  const meta = order.deliverySearchMeta || {};
  const sid = seller?._id ?? order.seller;
  return {
    orderId: order.orderId,
    workflowStatus: order.workflowStatus || WORKFLOW_STATUS.DELIVERY_SEARCH,
    sellerId: sid != null ? String(sid) : undefined,
    radiusMeters: meta.radiusMeters ?? INITIAL_DELIVERY_RADIUS_M(),
    preview: {
      pickup,
      drop,
      total: order.pricing?.total ?? 0,
      earnings: Math.round(Number(order.paymentBreakdown?.riderPayoutTotal ?? order.riderEarnings ?? 0)),
      distanceKm: Number(order.paymentBreakdown?.distanceKmActual ?? order.pricing?.distanceKmActual ?? 0),
    },
    deliverySearchExpiresAt: order.deliverySearchExpiresAt,
    ...extra,
  };
}
const PICKUP_RADIUS_M = () =>
  parseInt(process.env.PICKUP_RADIUS_METERS || "150", 10);
const OTP_RADIUS_M = () =>
  parseInt(process.env.DELIVERY_OTP_RADIUS_METERS || "150", 10);
const OTP_EXPIRY_MS = () =>
  parseInt(process.env.DELIVERY_OTP_EXPIRY_MS || "300000", 10);

export function resolveWorkflowStatus(order) {
  if (order.workflowVersion >= 2 && order.workflowStatus) {
    return order.workflowStatus;
  }
  return workflowFromLegacyStatus(order.status);
}

/**
 * After creating a new order document (v2), schedule seller timeout and emit.
 */
export async function afterPlaceOrderV2(orderDoc) {
  const orderId = orderDoc.orderId;
  const now = Date.now();
  const delayMs = orderDoc.sellerAcceptanceTimeoutMs
    ? (orderDoc.sellerPendingExpiresAt
        ? Math.max(0, new Date(orderDoc.sellerPendingExpiresAt).getTime() - now)
        : orderDoc.sellerAcceptanceTimeoutMs)
    : (orderDoc.sellerPendingExpiresAt
        ? Math.max(0, new Date(orderDoc.sellerPendingExpiresAt).getTime() - now)
        : undefined);

  await scheduleSellerTimeoutJob(orderId, delayMs);
  emitToSeller(orderDoc.seller?.toString(), {
    event: "order:new",
    payload: {
      orderId,
      workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
      sellerPendingExpiresAt: orderDoc.sellerPendingExpiresAt,
      sellerAcceptanceTimeoutMs: orderDoc.sellerAcceptanceTimeoutMs,
    },
  });
}

// Workflow timeout scheduling delegates to the jobSchedulerPort (P2.6).
// The function names below remain for in-file callers; the implementation
// lives in services/workflow/bullJobScheduler.js behind the port.
export async function scheduleSellerTimeoutJob(orderId, delayMs) {
  return scheduleSellerTimeout(orderId, delayMs);
}

export async function removeSellerTimeoutJob(orderId) {
  return removeSellerTimeout(orderId);
}

export async function scheduleDeliveryTimeoutJob(orderId, attempt = 1) {
  return scheduleDeliveryTimeout(orderId, attempt);
}

export async function removeDeliveryTimeoutJob(orderId, attempt = 1) {
  return removeDeliveryTimeout(orderId, attempt);
}

export async function scheduleReturnPickupTimeoutJob(orderId, attempt = 1) {
  return scheduleReturnPickupTimeout(orderId, attempt);
}

export async function removeReturnPickupTimeoutJob(orderId, attempt = 1) {
  return removeReturnPickupTimeout(orderId, attempt);
}

/**
 * Seller accepts: SELLER_PENDING -> DELIVERY_SEARCH (atomic).
 *
 * Advance orders accepted before their prep window stop at SELLER_ACCEPTED
 * (nothing goes to any rider); accepting the 1-hour reminder moves them from
 * SELLER_ACCEPTED -> DELIVERY_SEARCH.
 */
export async function sellerAcceptAtomic(sellerId, orderId) {
  orderId = await requireCanonicalOrderId(orderId);
  const now = new Date();
  const sellerMs = DEFAULT_SELLER_TIMEOUT_MS();
  const deliveryMs = DEFAULT_DELIVERY_TIMEOUT_MS();

  // City delivery method: copied onto the order when it was placed. Orders
  // without it (placed before this setting existed, or the lookup failed)
  // get the city's current method now.
  const existing = await Order.findOne({ orderId, seller: sellerId })
    .select("deliveryFulfillment.mode workflowStatus deliveryMethod scheduledDate scheduledStartTime")
    .lean();

  const releasing = existing?.workflowStatus === WORKFLOW_STATUS.SELLER_ACCEPTED;
  if (releasing && isBeforePrepWindow(existing, now)) {
    const err = new Error(
      "This advance order is already accepted. You will get a reminder 1 hour before its slot.",
    );
    err.statusCode = 409;
    throw err;
  }
  if (existing && !releasing && isBeforePrepWindow(existing, now)) {
    return sellerHoldScheduled(sellerId, orderId, now);
  }
  const fromStatus = releasing
    ? WORKFLOW_STATUS.SELLER_ACCEPTED
    : WORKFLOW_STATUS.SELLER_PENDING;
  let fulfillmentSet = null;
  let deliveryMode = existing?.deliveryFulfillment?.mode || null;
  if (existing && !deliveryMode) {
    const r = await resolveDeliveryModeForSeller(sellerId);
    deliveryMode = r.mode;
    fulfillmentSet = {
      "deliveryFulfillment.mode": r.mode,
      "deliveryFulfillment.provider": r.provider,
      "deliveryFulfillment.city": r.city,
      "deliveryFulfillment.vehicleMode": r.vehicleMode,
      "deliveryFulfillment.status": r.mode === "THIRD_PARTY" ? "NOT_SENT" : null,
    };
  }
  if (deliveryMode === "THIRD_PARTY") {
    return sellerAcceptThirdParty(sellerId, orderId, now, fulfillmentSet, fromStatus);
  }

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      seller: sellerId,
      workflowVersion: { $gte: 2 },
      ...acceptableFrom(fromStatus, now),
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
        status: legacyStatusFromWorkflow(WORKFLOW_STATUS.DELIVERY_SEARCH),
        sellerAcceptedAt: now,
        deliverySearchExpiresAt: new Date(now.getTime() + deliveryMs),
        deliverySearchMeta: {
          radiusMeters: INITIAL_DELIVERY_RADIUS_M(),
          attempt: 1,
          lastBroadcastAt: now,
        },
        ...(fulfillmentSet || {}),
      },
      // CRITICAL FIX: Remove expiresAt to prevent TTL index from auto-deleting the order
      $unset: { expiresAt: 1 },
    },
    { new: true },
  )
    .populate("customer", "name phone")
    .populate("seller", "shopName address name location serviceRadius");

  if (!updated) {
    const err = new Error("Order not available for acceptance or expired");
    err.statusCode = 409;
    throw err;
  }

  await removeSellerTimeoutJob(orderId);
  await scheduleDeliveryTimeoutJob(orderId, 1);

  await DeliveryAssignment.create({
    orderMongoId: updated._id,
    orderId: updated.orderId,
    status: "broadcasting",
    radiusMeters: INITIAL_DELIVERY_RADIUS_M(),
    attempt: 1,
    expiresAt: updated.deliverySearchExpiresAt,
  });

  emitOrderStatusUpdate(
    updated.orderId,
    {
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      deliverySearchExpiresAt: updated.deliverySearchExpiresAt,
    },
    updated.customer?._id || updated.customer,
  );
  await emitDeliveryBroadcastForSeller(
    updated.seller,
    deliveryBroadcastPayloadFromOrder(updated),
  );

  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CONFIRMED, {
    orderId: updated.orderId,
    customerId: updated.customer?._id || updated.customer,
    userId: updated.customer?._id || updated.customer,
    sellerId: updated.seller?._id || updated.seller,
  });

  return updated;
}

/**
 * Seller accepts an order of a THIRD_PARTY city: SELLER_PENDING -> DELIVERY_SEARCH
 * without any rider broadcast, timeout job or DeliveryAssignment (our riders
 * never see it), then the order is sent to the provider in the background.
 * deliverySearchExpiresAt stays empty so the rider-search timeout never
 * cancels it; the provider sweep retries failed hand-offs instead.
 */
async function sellerAcceptThirdParty(sellerId, orderId, now, fulfillmentSet, fromStatus) {
  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      seller: sellerId,
      workflowVersion: { $gte: 2 },
      ...acceptableFrom(fromStatus, now),
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
        status: legacyStatusFromWorkflow(WORKFLOW_STATUS.DELIVERY_SEARCH),
        sellerAcceptedAt: now,
        deliverySearchExpiresAt: null,
        ...(fulfillmentSet || {}),
      },
      $unset: { expiresAt: 1 },
    },
    { new: true },
  )
    .populate("customer", "name phone")
    .populate("seller", "shopName address name location serviceRadius");

  if (!updated) {
    const err = new Error("Order not available for acceptance or expired");
    err.statusCode = 409;
    throw err;
  }

  await removeSellerTimeoutJob(orderId);

  emitOrderStatusUpdate(
    updated.orderId,
    {
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      deliveryMode: "THIRD_PARTY",
      deliveryProvider: updated.deliveryFulfillment?.provider || null,
    },
    updated.customer?._id || updated.customer,
  );

  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CONFIRMED, {
    orderId: updated.orderId,
    customerId: updated.customer?._id || updated.customer,
    userId: updated.customer?._id || updated.customer,
    sellerId: updated.seller?._id || updated.seller,
  });

  // The provider is called only once the seller marks the order Packed
  // (see updateOrderStatus), so its rider never waits for an unpacked order.
  return updated;
}

/** Filter for the state an accept starts from. */
function acceptableFrom(fromStatus, now) {
  if (fromStatus === WORKFLOW_STATUS.SELLER_ACCEPTED) {
    return { workflowStatus: WORKFLOW_STATUS.SELLER_ACCEPTED };
  }
  return {
    workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
    $and: [
      {
        $or: [
          { sellerPendingExpiresAt: { $gt: now } },
          { sellerPendingExpiresAt: null },
          { sellerPendingExpiresAt: { $exists: false } },
        ],
      },
      {
        $or: [{ paymentMode: { $ne: "ONLINE" } }, { paymentStatus: "PAID" }],
      },
    ],
  };
}

/** First accept of an advance order: confirm the booking, start nothing. */
async function sellerHoldScheduled(sellerId, orderId, now) {
  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      seller: sellerId,
      workflowVersion: { $gte: 2 },
      ...acceptableFrom(WORKFLOW_STATUS.SELLER_PENDING, now),
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.SELLER_ACCEPTED,
        status: legacyStatusFromWorkflow(WORKFLOW_STATUS.SELLER_ACCEPTED),
        sellerAcceptedAt: now,
      },
      $unset: { expiresAt: 1 },
    },
    { new: true },
  );
  if (!updated) {
    const err = new Error("Order not available for acceptance or expired");
    err.statusCode = 409;
    throw err;
  }

  await removeSellerTimeoutJob(orderId);
  emitOrderStatusUpdate(
    updated.orderId,
    { workflowStatus: WORKFLOW_STATUS.SELLER_ACCEPTED },
    updated.customer,
  );
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CONFIRMED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    sellerId: updated.seller,
    deliveryMethod: updated.deliveryMethod,
    scheduledDate: updated.scheduledDate,
  });
  return updated;
}

/**
 * Seller rejects: SELLER_PENDING -> CANCELLED + compensation.
 */
export async function sellerRejectAtomic(sellerId, orderId) {
  orderId = await requireCanonicalOrderId(orderId);
  const now = new Date();
  const order = await Order.findOneAndUpdate(
    {
      orderId,
      seller: sellerId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
      $or: [
        { sellerPendingExpiresAt: { $gt: now } },
        { sellerPendingExpiresAt: null },
        { sellerPendingExpiresAt: { $exists: false } },
      ],
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.CANCELLED,
        status: "cancelled",
        cancelledBy: "seller",
        cancelReason: "Rejected by seller",
      },
    },
    { new: true },
  );

  if (!order) {
    const err = new Error("Order not available to reject");
    err.statusCode = 409;
    throw err;
  }

  await removeSellerTimeoutJob(orderId);
  await compensateOrderCancellation(order, orderId);

  emitOrderStatusUpdate(order.orderId, {
    workflowStatus: WORKFLOW_STATUS.CANCELLED,
  }, order.customer);
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
    orderId: order.orderId,
    customerId: order.customer,
    userId: order.customer,
    sellerId: order.seller,
    customerMessage: "Your order was cancelled by the seller.",
    sellerMessage: `Order #${order.orderId} was cancelled.`,
  });
  return order;
}

function toDeliveryObjectId(deliveryId) {
  if (deliveryId == null) return null;
  try {
    const s = String(deliveryId);
    if (!mongoose.Types.ObjectId.isValid(s)) return null;
    return new mongoose.Types.ObjectId(s);
  } catch {
    return null;
  }
}

/**
 * First delivery partner to accept wins (atomic).
 */
export async function deliveryAcceptAtomic(deliveryId, orderId, idempotencyKey) {
  orderId = await requireCanonicalOrderId(orderId);
  const deliveryOid = toDeliveryObjectId(deliveryId);
  if (!deliveryOid) {
    const err = new Error("Invalid delivery account");
    err.statusCode = 400;
    throw err;
  }

  if (idempotencyKey) {
    try {
      const redis = getRedisClient();
      if (redis) {
        const cacheKey = `idem:delivery_accept:${orderId}:${idempotencyKey}`;
        const hit = await redis.get(cacheKey);
        if (hit) {
          const order = await Order.findOne({ orderId }).lean();
          return { order, duplicate: true };
        }
      }
    } catch {
      /* idempotency optional if Redis unavailable */
    }
  }

  const now = new Date();
  const existingOrder = await Order.findOne({ orderId }).select("status").lean();
  const nextStatus = existingOrder?.status === "packed" ? "packed" : legacyStatusFromWorkflow(WORKFLOW_STATUS.DELIVERY_ASSIGNED);

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      deliveryBoy: null,
      deliverySearchExpiresAt: { $gt: now },
      skippedBy: { $nin: [deliveryOid] },
      // Orders of third-party cities are never offered to our riders.
      "deliveryFulfillment.mode": { $ne: "THIRD_PARTY" },
    },
    {
      $set: {
        deliveryBoy: deliveryOid,
        workflowStatus: WORKFLOW_STATUS.DELIVERY_ASSIGNED,
        status: nextStatus,
        assignedAt: now,
        deliveryRiderStep: 1,
      },
      $inc: { assignmentVersion: 1 },
    },
    { new: true },
  );

  if (!updated) {
    const o = await Order.findOne({ orderId }).lean();
    if (!o) {
      const err = new Error("Order not found");
      err.statusCode = 404;
      throw err;
    }
    let msg = "Order already assigned or not available";
    if (o.deliveryFulfillment?.mode === "THIRD_PARTY") {
      msg = "This order is delivered by a partner company, not by our riders.";
    } else if (o.deliverySearchExpiresAt && new Date(o.deliverySearchExpiresAt) <= now) {
      msg =
        "Accept window has expired. Wait for the next delivery request.";
    } else if (o.deliveryBoy) {
      msg = "Another rider already accepted this order.";
    } else if (
      (o.skippedBy || []).some((id) => id.toString() === deliveryOid.toString())
    ) {
      msg =
        "You rejected this order earlier, so it cannot be accepted now.";
    } else if (o.workflowStatus !== WORKFLOW_STATUS.DELIVERY_SEARCH) {
      msg = "This order is no longer open for delivery.";
    }
    const err = new Error(msg);
    err.statusCode = 409;
    throw err;
  }

  if (idempotencyKey) {
    try {
      const redis = getRedisClient();
      if (redis) {
        await redis.set(
          `idem:delivery_accept:${orderId}:${idempotencyKey}`,
          "1",
          "EX",
          86400,
        );
      }
    } catch {
      /* ignore */
    }
  }

  await announceRiderAssigned(updated, deliveryOid);

  return { order: updated, duplicate: false };
}

/** Everything that follows an order getting its rider (accepted or assigned). */
async function announceRiderAssigned(updated, deliveryOid) {
  await removeDeliveryTimeoutJob(updated.orderId, updated.deliverySearchMeta?.attempt || 1);

  const lastBroadcast = await DeliveryAssignment.findOne({
    orderId: updated.orderId,
    status: "broadcasting",
  }).sort({ createdAt: -1 });
  if (lastBroadcast) {
    lastBroadcast.status = "assigned";
    lastBroadcast.winnerDeliveryId = deliveryOid;
    await lastBroadcast.save();
  }

  emitNotificationEvent(NOTIFICATION_EVENTS.DELIVERY_ASSIGNED, {
    orderId: updated.orderId,
    deliveryId: deliveryOid,
    customerId: updated.customer,
    sellerId: updated.seller,
  });

  await retractDeliveryBroadcastForOrder(updated.orderId, deliveryOid);

  emitOrderStatusUpdate(
    updated.orderId,
    {
      workflowStatus: WORKFLOW_STATUS.DELIVERY_ASSIGNED,
      deliveryBoyId: deliveryOid.toString(),
    },
    updated.customer,
  );
}

/**
 * Admin gives a waiting order to a rider (after calling them). Unlike a rider's
 * own Accept it ignores the round timer, earlier skips and the online flag.
 */
export async function adminAssignRiderAtomic(orderId, deliveryId) {
  orderId = await requireCanonicalOrderId(orderId);
  const deliveryOid = toDeliveryObjectId(deliveryId);
  const rider = deliveryOid
    ? await Delivery.findOne({ _id: deliveryOid, isVerified: true }).select("_id").lean()
    : null;
  if (!rider) {
    const err = new Error("Choose a verified delivery partner");
    err.statusCode = 400;
    throw err;
  }

  const existing = await Order.findOne({ orderId }).select("status").lean();
  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      deliveryBoy: null,
      status: { $ne: "cancelled" },
      "deliveryFulfillment.mode": { $ne: "THIRD_PARTY" },
    },
    {
      $set: {
        deliveryBoy: deliveryOid,
        workflowStatus: WORKFLOW_STATUS.DELIVERY_ASSIGNED,
        status:
          existing?.status === "packed"
            ? "packed"
            : legacyStatusFromWorkflow(WORKFLOW_STATUS.DELIVERY_ASSIGNED),
        assignedAt: new Date(),
        deliveryRiderStep: 1,
      },
      $inc: { assignmentVersion: 1 },
    },
    { new: true },
  );
  if (!updated) {
    const err = new Error("This order is not waiting for a delivery partner");
    err.statusCode = 409;
    throw err;
  }

  // The rider did not tap Accept, so tell their app to open the order. Sent
  // before the withdrawal so an open request popup closes cleanly.
  emitToDelivery(deliveryOid, {
    event: "delivery:assigned",
    payload: { orderId: updated.orderId },
  });
  await announceRiderAssigned(updated, deliveryOid);
  return updated;
}

export async function processSellerTimeoutJob({ orderId }) {
  const now = new Date();
  const order = await Order.findOne({ orderId, workflowVersion: { $gte: 2 } });
  if (!order || order.workflowStatus !== WORKFLOW_STATUS.SELLER_PENDING) return;

  if (order.sellerPendingExpiresAt && order.sellerPendingExpiresAt > now) {
    return;
  }

  const timeoutSeconds = order.sellerAcceptanceTimeoutMs
    ? Math.round(order.sellerAcceptanceTimeoutMs / 1000)
    : (order.sellerPendingExpiresAt && order.createdAt
        ? Math.max(1, Math.round((new Date(order.sellerPendingExpiresAt).getTime() - new Date(order.createdAt).getTime()) / 1000))
        : 60);
  const cancelReason = `Seller timeout (${timeoutSeconds}s)`;

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.SELLER_PENDING,
      $or: [
        { sellerPendingExpiresAt: { $lte: now } },
        { sellerPendingExpiresAt: null },
        { sellerPendingExpiresAt: { $exists: false } },
      ],
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.CANCELLED,
        status: "cancelled",
        cancelledBy: "system",
        cancelReason,
      },
    },
    { new: true },
  );

  if (!updated) return;

  await compensateOrderCancellation(updated, orderId);

  emitOrderStatusUpdate(orderId, { workflowStatus: WORKFLOW_STATUS.CANCELLED }, updated.customer);
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    sellerId: updated.seller,
    customerMessage: "Your order was cancelled because seller did not accept in time.",
    sellerMessage: `Order #${updated.orderId} was cancelled due to timeout.`,
  });
}

export async function processDeliveryTimeoutJob({ orderId, attempt }) {
  const now = new Date();
  const order = await Order.findOne({ orderId, workflowVersion: { $gte: 2 } });
  if (!order || order.workflowStatus !== WORKFLOW_STATUS.DELIVERY_SEARCH) return;
  // Third-party orders have no rider search to time out.
  if (order.deliveryFulfillment?.mode === "THIRD_PARTY") return;

  if (order.deliverySearchExpiresAt && order.deliverySearchExpiresAt > now) {
    return;
  }

  const meta = order.deliverySearchMeta || {};
  const currentAttempt = meta.attempt || attempt || 1;
  const maxAttempts = DELIVERY_SEARCH_MAX_ATTEMPTS();

  // After the normal attempts the order stays open: same radius, longer
  // rounds, admins alerted so they can assign a rider. It is cancelled only
  // NO_RIDER_CANCEL_MS after the store accepted it. Advance orders are never
  // cancelled for want of a rider: the customer has waited days.
  const scheduled = order.deliveryMethod === "SCHEDULED";
  const cancelAt =
    new Date(order.sellerAcceptedAt || order.createdAt).getTime() + NO_RIDER_CANCEL_MS();
  const keepSearching =
    currentAttempt >= maxAttempts && (scheduled || now.getTime() < cancelAt);
  if (currentAttempt >= maxAttempts && order.deliveryBoy) return;

  if (currentAttempt < maxAttempts || keepSearching) {
    const radius = meta.radiusMeters || INITIAL_DELIVERY_RADIUS_M();
    const nextRadius = keepSearching
      ? radius
      : Math.round(radius * DELIVERY_RADIUS_MULTIPLIER());
    const deliveryMs = keepSearching
      ? parseInt(process.env.SCHEDULED_RIDER_RETRY_MINUTES || "3", 10) * 60 * 1000
      : DEFAULT_DELIVERY_TIMEOUT_MS();
    const roundEnd = now.getTime() + deliveryMs;
    // The last round of an instant order ends at its cancel time.
    const nextExpiry = new Date(
      keepSearching && !scheduled ? Math.min(roundEnd, cancelAt) : roundEnd,
    );

    await Order.findOneAndUpdate(
      {
        orderId,
        workflowVersion: { $gte: 2 },
        workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      },
      {
        $set: {
          deliverySearchExpiresAt: nextExpiry,
          deliverySearchMeta: {
            radiusMeters: nextRadius,
            attempt: currentAttempt + 1,
            lastBroadcastAt: now,
          },
          // A missed popup counts as a skip; offer the order to everyone again.
          ...(keepSearching ? { skippedBy: [] } : {}),
        },
      },
    );

    await scheduleDeliveryTimeoutJob(orderId, currentAttempt + 1);
    if (keepSearching) await alertAdminsNoRider(order);

    const orderRich = await Order.findOne({ orderId })
      .populate("seller", "shopName address name location serviceRadius")
      .lean();
    // A rider may have taken it meanwhile; then there is nothing to offer.
    if (orderRich?.workflowStatus === WORKFLOW_STATUS.DELIVERY_SEARCH) {
      await emitDeliveryBroadcastForSeller(
        orderRich.seller,
        deliveryBroadcastPayloadFromOrder(orderRich, {
          retryAttempt: currentAttempt + 1,
          // Tells the rider app to show the popup again.
          ...(keepSearching ? { reoffer: true } : {}),
        }),
        { skipPushFor: orderRich.skippedBy || [] },
      );
    }
    return;
  }

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowVersion: { $gte: 2 },
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.CANCELLED,
        status: "cancelled",
        cancelledBy: "system",
        cancelReason: "No delivery partner (timeout)",
      },
    },
    { new: true },
  );

  if (!updated) return;

  await compensateOrderCancellation(updated, orderId);
  emitOrderStatusUpdate(orderId, { workflowStatus: WORKFLOW_STATUS.CANCELLED }, updated.customer);
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    sellerId: updated.seller,
    customerMessage:
      "Order was cancelled because no delivery partner was available.",
    sellerMessage:
      `Order #${updated.orderId} was cancelled because no delivery partner was available.`,
  });
}

/**
 * Build a return-pickup broadcast payload that mirrors the delivery-broadcast
 * shape used by riders today. Keeping fields stable means delivery clients
 * don't need to be updated when this state machine fires re-broadcasts.
 */
function returnPickupBroadcastPayloadFromOrder(order, extra = {}) {
  const meta = order.returnSearchMeta || {};
  const items = Array.isArray(order.items)
    ? order.items.map((item) => ({
        name: item.name,
        quantity: item.quantity,
        image: item.image || item.thumbnail,
      }))
    : [];
  return {
    orderId: order.orderId,
    type: "RETURN_PICKUP",
    isReturnPickup: true,
    radiusMeters: meta.radiusMeters ?? INITIAL_RETURN_PICKUP_RADIUS_M(),
    items,
    preview: {
      pickup: order.address?.completeAddress || "Customer Address",
      drop: order.sellerBranchArea || "Seller Store",
      total: order.pricing?.total ?? 0,
      earnings: Math.round(Number(order.paymentBreakdown?.riderPayoutTotal ?? order.riderEarnings ?? 0)),
      distanceKm: Number(order.paymentBreakdown?.distanceKmActual ?? order.pricing?.distanceKmActual ?? 0),
    },
    deliverySearchExpiresAt: order.returnSearchExpiresAt,
    ...extra,
  };
}

/**
 * Kick off a return-pickup broadcast with a real timeout / retry state
 * machine — analogous to delivery search. Persists `returnSearchExpiresAt`
 * + `returnSearchMeta`, emits the broadcast, and schedules attempt 1's
 * timeout job. Idempotent: if a search is already in flight we bail out
 * so re-triggering the seller flow can't blow up the schedule.
 */
export async function startReturnPickupBroadcast(order) {
  if (!order || !order.orderId) return null;

  const now = new Date();
  const returnMs = DEFAULT_RETURN_PICKUP_TIMEOUT_MS();
  const radius = INITIAL_RETURN_PICKUP_RADIUS_M();
  const expiresAt = new Date(now.getTime() + returnMs);

  const updated = await Order.findOneAndUpdate(
    {
      orderId: order.orderId,
      returnStatus: "return_pickup_assigned",
      returnDeliveryBoy: null,
    },
    {
      $set: {
        returnSearchExpiresAt: expiresAt,
        returnSearchMeta: {
          radiusMeters: radius,
          attempt: 1,
          lastBroadcastAt: now,
        },
      },
    },
    { new: true },
  );
  if (!updated) return null;

  await scheduleReturnPickupTimeoutJob(updated.orderId, 1);

  const customerLocation = updated.address?.location;
  await emitReturnBroadcastForCustomer(
    customerLocation,
    returnPickupBroadcastPayloadFromOrder(updated),
  );

  return updated;
}

/**
 * Bull processor for return-pickup timeout jobs. On each fire:
 *   - If the pickup was accepted / status moved on → exit.
 *   - If still in flight and the expiry has lapsed:
 *       - Under max attempts → expand radius, re-broadcast, schedule next.
 *       - At max attempts → revert to "return_approved" and ping the seller.
 */
export async function processReturnPickupTimeoutJob({ orderId, attempt }) {
  const now = new Date();
  const order = await Order.findOne({ orderId });
  if (!order) return;

  if (
    order.returnStatus !== "return_pickup_assigned" ||
    order.returnDeliveryBoy
  ) {
    return;
  }

  if (order.returnSearchExpiresAt && order.returnSearchExpiresAt > now) {
    return;
  }

  const meta = order.returnSearchMeta || {};
  const currentAttempt = meta.attempt || attempt || 1;
  const maxAttempts = RETURN_PICKUP_SEARCH_MAX_ATTEMPTS();

  if (currentAttempt < maxAttempts) {
    const nextRadius = Math.round(
      (meta.radiusMeters || INITIAL_RETURN_PICKUP_RADIUS_M()) *
        RETURN_PICKUP_RADIUS_MULTIPLIER(),
    );
    const returnMs = DEFAULT_RETURN_PICKUP_TIMEOUT_MS();
    const nextExpiry = new Date(now.getTime() + returnMs);

    const updated = await Order.findOneAndUpdate(
      {
        orderId,
        returnStatus: "return_pickup_assigned",
        returnDeliveryBoy: null,
      },
      {
        $set: {
          returnSearchExpiresAt: nextExpiry,
          returnSearchMeta: {
            radiusMeters: nextRadius,
            attempt: currentAttempt + 1,
            lastBroadcastAt: now,
          },
        },
      },
      { new: true },
    );
    if (!updated) return;

    await scheduleReturnPickupTimeoutJob(orderId, currentAttempt + 1);

    const customerLocation = updated.address?.location;
    await emitReturnBroadcastForCustomer(
      customerLocation,
      returnPickupBroadcastPayloadFromOrder(updated, {
        retryAttempt: currentAttempt + 1,
      }),
    );
    return;
  }

  // Out of attempts — back to "approved" so the seller can re-assign manually.
  const reverted = await Order.findOneAndUpdate(
    {
      orderId,
      returnStatus: "return_pickup_assigned",
      returnDeliveryBoy: null,
    },
    {
      $set: { returnStatus: "return_approved" },
      $unset: { returnSearchExpiresAt: 1, returnSearchMeta: 1 },
    },
    { new: true },
  );
  if (!reverted) return;

  try {
    await retractDeliveryBroadcastForOrder(reverted.orderId, null);
  } catch (e) {
    logger.warn("processReturnPickupTimeoutJob retract failed", {
      scope: "processReturnPickupTimeoutJob",
      orderId,
      error: e.message,
    });
  }

  emitNotificationEvent(NOTIFICATION_EVENTS.RETURN_REJECTED, {
    orderId: reverted.orderId,
    sellerId: reverted.seller,
    customerId: reverted.customer,
    data: {
      reason:
        "No delivery partner was available for the return pickup. Please reassign manually.",
    },
  });
}

export async function customerCancelV2(customerId, orderId, reason) {
  orderId = await requireCanonicalOrderId(orderId);
  const order = await Order.findOne({ orderId, customer: customerId });
  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  const ws = resolveWorkflowStatus(order);
  // An online order still waiting for (or failed) payment has not reached the
  // seller yet, so the customer may drop it. A captured payment moves the
  // order to SELLER_PENDING, so CREATED here always means "not paid".
  const unpaidOnlineOrder =
    ws === WORKFLOW_STATUS.CREATED &&
    String(order.paymentMode || "").toUpperCase() === "ONLINE" &&
    !["CAPTURED", "PAID", "SUCCESS"].includes(String(order.paymentStatus || "").toUpperCase());
  // Customer may cancel until the rider picks the order up, but only inside the
  // cancel window (default 2 min) — whether or not the seller already accepted.
  const withinWindowStatuses = [
    WORKFLOW_STATUS.SELLER_PENDING,
    WORKFLOW_STATUS.SELLER_ACCEPTED,
    WORKFLOW_STATUS.DELIVERY_SEARCH,
    WORKFLOW_STATUS.DELIVERY_ASSIGNED,
  ];
  const windowCancellable = withinWindowStatuses.includes(ws);
  if (!windowCancellable && !unpaidOnlineOrder) {
    const err = new Error(
      ws === WORKFLOW_STATUS.PICKUP_READY || ws === WORKFLOW_STATUS.OUT_FOR_DELIVERY
        ? "Order cannot be cancelled after the delivery partner has picked it up"
        : "Order cannot be cancelled after confirmation",
    );
    err.statusCode = 400;
    throw err;
  }

  if (windowCancellable) {
    const win = getCustomerCancelWindow(order);
    if (!win.open) {
      const mins = Math.round(win.windowMs / 60000);
      const err = new Error(
        `Cancellation window (${mins} min) is over. This order can no longer be cancelled.`,
      );
      err.statusCode = 400;
      throw err;
    }
  }

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      customer: customerId,
      workflowStatus: ws,
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.CANCELLED,
        status: "cancelled",
        cancelledBy: "customer",
        cancelReason: reason || "Cancelled by customer",
      },
    },
    { new: true },
  );

  if (!updated) {
    const err = new Error("Unable to cancel");
    err.statusCode = 400;
    throw err;
  }

  await removeSellerTimeoutJob(orderId);

  // Seller already accepted: stop the rider search / free the assigned rider.
  if (
    ws === WORKFLOW_STATUS.DELIVERY_SEARCH ||
    ws === WORKFLOW_STATUS.DELIVERY_ASSIGNED
  ) {
    const attempt = updated.deliverySearchMeta?.attempt || 1;
    for (let a = 1; a <= Math.max(attempt, 1); a += 1) {
      await removeDeliveryTimeoutJob(orderId, a).catch(() => {});
    }
    await DeliveryAssignment.updateMany(
      { orderId, status: { $in: ["broadcasting", "assigned"] } },
      { $set: { status: "cancelled" } },
    ).catch(() => {});
    await retractDeliveryBroadcastForOrder(orderId, null).catch(() => {});
  }

  await compensateOrderCancellation(updated, orderId);
  emitOrderStatusUpdate(orderId, { workflowStatus: WORKFLOW_STATUS.CANCELLED }, updated.customer);
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_CANCELLED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    sellerId: updated.seller,
    deliveryId: updated.deliveryBoy || undefined,
    customerMessage: "Your order has been cancelled successfully.",
    sellerMessage: `Order #${updated.orderId} was cancelled by customer.`,
    deliveryMessage: `Order #${updated.orderId} was cancelled by the customer. Please do not proceed with pickup.`,
  });
  return updated;
}

/**
 * Rider at seller location — step 1 → 2 (DELIVERY_ASSIGNED → PICKUP_READY).
 */
export async function markArrivedAtStoreAtomic(deliveryId, orderId, lat, lng) {
  orderId = await requireCanonicalOrderId(orderId);
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    const err = new Error("Valid lat/lng required");
    err.statusCode = 400;
    throw err;
  }

  const order = await Order.findOne({
    orderId,
    deliveryBoy: deliveryId,
    workflowVersion: { $gte: 2 },
  });

  if (!order || order.workflowStatus !== WORKFLOW_STATUS.DELIVERY_ASSIGNED) {
    const err = new Error("Invalid state: arrive at store first");
    err.statusCode = 409;
    throw err;
  }

  const seller = await Seller.findById(order.seller).select("location").lean();
  const coords = seller?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) {
    const err = new Error("Seller location not configured");
    err.statusCode = 400;
    throw err;
  }
  const [slng, slat] = coords;
  const d = distanceMeters(lat, lng, slat, slng);
  /*
  if (d > PICKUP_RADIUS_M()) {
    const err = new Error(`Too far from store (>${PICKUP_RADIUS_M()}m)`);
    err.statusCode = 400;
    throw err;
  }
  */

  const now = new Date();
  const existingOrder = await Order.findOne({ orderId }).select("status").lean();
  const nextStatus = existingOrder?.status === "packed" ? "packed" : legacyStatusFromWorkflow(WORKFLOW_STATUS.PICKUP_READY);

  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowStatus: WORKFLOW_STATUS.DELIVERY_ASSIGNED,
      deliveryBoy: deliveryId,
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.PICKUP_READY,
        status: nextStatus,
        pickupReadyAt: now,
        deliveryRiderStep: 2,
      },
    },
    { new: true },
  );

  if (!updated) {
    const err = new Error("Could not mark arrived at store");
    err.statusCode = 409;
    throw err;
  }

  emitOrderStatusUpdate(
    orderId,
    { workflowStatus: WORKFLOW_STATUS.PICKUP_READY },
    updated.customer,
  );
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_PACKED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    sellerId: updated.seller,
    deliveryId: updated.deliveryBoy,
  });
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_READY, {
    orderId: updated.orderId,
    deliveryId: updated.deliveryBoy,
    sellerId: updated.seller,
  });
  return updated;
}

export async function confirmPickupAtomic(deliveryId, orderId, lat, lng) {
  orderId = await requireCanonicalOrderId(orderId);
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng)
  ) {
    const err = new Error("Valid lat/lng required");
    err.statusCode = 400;
    throw err;
  }

  const order = await Order.findOne({
    orderId,
    deliveryBoy: deliveryId,
    workflowVersion: { $gte: 2 },
  });

  const prePickup = new Set([
    WORKFLOW_STATUS.DELIVERY_ASSIGNED,
    WORKFLOW_STATUS.PICKUP_READY,
  ]);
  if (!order || !prePickup.has(order.workflowStatus)) {
    const err = new Error("Invalid state for pickup confirmation");
    err.statusCode = 409;
    throw err;
  }

  const seller = await Seller.findById(order.seller).select("location").lean();
  const coords = seller?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) {
    const err = new Error("Seller location not configured");
    err.statusCode = 400;
    throw err;
  }
  const [slng, slat] = coords;
  const d = distanceMeters(lat, lng, slat, slng);
  /*
  if (d > PICKUP_RADIUS_M()) {
    const err = new Error(`Too far from store (>${PICKUP_RADIUS_M()}m)`);
    err.statusCode = 400;
    throw err;
  }
  */

  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    {
      orderId,
      workflowStatus: { $in: [...prePickup] },
      deliveryBoy: deliveryId,
    },
    {
      $set: {
        workflowStatus: WORKFLOW_STATUS.OUT_FOR_DELIVERY,
        status: legacyStatusFromWorkflow(WORKFLOW_STATUS.OUT_FOR_DELIVERY),
        pickupConfirmedAt: now,
        outForDeliveryAt: now,
        deliveryRiderStep: 3,
      },
    },
    { new: true },
  );

  if (!updated) {
    const err = new Error("Pickup confirm failed");
    err.statusCode = 409;
    throw err;
  }

  emitOrderStatusUpdate(
    orderId,
    {
      workflowStatus: WORKFLOW_STATUS.OUT_FOR_DELIVERY,
    },
    updated.customer,
  );
  emitNotificationEvent(NOTIFICATION_EVENTS.OUT_FOR_DELIVERY, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    deliveryId: updated.deliveryBoy,
    sellerId: updated.seller,
  });
  return updated;
}

/**
 * OUT_FOR_DELIVERY (or legacy out_for_delivery): advance UI step 3 → 4 (near customer / ready for OTP).
 */
export async function advanceDeliveryRiderUiAtomic(deliveryId, orderId) {
  orderId = await requireCanonicalOrderId(orderId);
  const order = await Order.findOne({
    orderId,
    deliveryBoy: deliveryId,
  });

  if (!order) {
    const err = new Error("Order not found");
    err.statusCode = 404;
    throw err;
  }

  const v2 = order.workflowVersion >= 2;
  if (v2) {
    if (order.workflowStatus !== WORKFLOW_STATUS.OUT_FOR_DELIVERY) {
      const err = new Error("Order is not out for delivery");
      err.statusCode = 409;
      throw err;
    }
  } else if (order.status !== "out_for_delivery") {
    const err = new Error("Order is not out for delivery");
    err.statusCode = 409;
    throw err;
  }

  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      deliveryBoy: order.deliveryBoy,
    },
    { $set: { deliveryRiderStep: 4 } },
    { new: true },
  );

  if (!updated) {
    const err = new Error("Could not update progress");
    err.statusCode = 409;
    throw err;
  }

  return updated;
}

/**
 * Resolve the rider's current location. Mirrors the legacy fallback:
 *   - if body lat/lng provided and valid → use it,
 *   - else read Delivery.location (GeoJSON [lng, lat]) and require it to
 *     be both non-default and refreshed within the last 5 minutes
 *     (so we never grant proximity bypass via stale cache).
 * Throws structured statusCode/code errors that the controller surfaces verbatim.
 */
async function resolveRiderLocation(deliveryId, bodyLat, bodyLng) {
  const fromBody =
    typeof bodyLat === "number" &&
    typeof bodyLng === "number" &&
    Number.isFinite(bodyLat) &&
    Number.isFinite(bodyLng);

  if (fromBody) {
    if (
      bodyLat < -90 ||
      bodyLat > 90 ||
      bodyLng < -180 ||
      bodyLng > 180
    ) {
      const err = new Error(
        "Latitude must be between -90 and 90, longitude between -180 and 180",
      );
      err.statusCode = 400;
      err.code = "LOCATION_REQUIRED";
      throw err;
    }
    return { lat: bodyLat, lng: bodyLng };
  }

  const delivery = await Delivery.findById(deliveryId).select(
    "location lastLocationAt",
  );
  if (!delivery) {
    const err = new Error("Delivery person not found");
    err.statusCode = 404;
    err.code = "DELIVERY_NOT_FOUND";
    throw err;
  }

  const coords = delivery.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) {
    const err = new Error(
      "Your location is not available. Please ensure location tracking is enabled.",
    );
    err.statusCode = 400;
    err.code = "LOCATION_REQUIRED";
    throw err;
  }

  const [lng, lat] = coords;
  if (Math.abs(lat) < 1e-5 && Math.abs(lng) < 1e-5) {
    const err = new Error(
      "Your location is not available. Please ensure location tracking is enabled.",
    );
    err.statusCode = 400;
    err.code = "LOCATION_REQUIRED";
    throw err;
  }

  if (!delivery.lastLocationAt) {
    const err = new Error(
      "Your location data is not available. Please ensure location tracking is enabled.",
    );
    err.statusCode = 400;
    err.code = "LOCATION_STALE";
    throw err;
  }

  const locationAge = Date.now() - delivery.lastLocationAt.getTime();
  if (locationAge > 5 * 60 * 1000) {
    const err = new Error(
      "Your location data is outdated. Please ensure location tracking is enabled and try again.",
    );
    err.statusCode = 400;
    err.code = "LOCATION_STALE";
    throw err;
  }

  return { lat, lng };
}

export async function requestHandoffOtpAtomic(deliveryId, orderId, lat, lng) {
  const order = await Order.findOne({
    orderId,
    deliveryBoy: deliveryId,
  });

  if (!order) {
    const err = new Error("Order not found or not assigned to you");
    err.statusCode = 404;
    err.code = "UNAUTHORIZED_DELIVERY";
    throw err;
  }

  // Accept either v2 workflow state OUT_FOR_DELIVERY *or* legacy v1
  // status "out_for_delivery" — the legacy controller didn't gate on
  // state at all, so this is the strictest backward-compatible guard.
  const isV2Out = order.workflowStatus === WORKFLOW_STATUS.OUT_FOR_DELIVERY;
  const isV1Out =
    (order.workflowVersion || 1) < 2 &&
    String(order.status || "").toLowerCase() === "out_for_delivery";
  if (!isV2Out && !isV1Out) {
    const err = new Error("Order not ready for OTP");
    err.statusCode = 409;
    err.code = "ORDER_NOT_READY";
    throw err;
  }

  const rider = await resolveRiderLocation(deliveryId, lat, lng);

  let cust = order.address?.location;
  if (
    typeof cust?.lat !== "number" ||
    typeof cust?.lng !== "number" ||
    !Number.isFinite(cust.lat) ||
    !Number.isFinite(cust.lng)
  ) {
    const sellerObj = await Seller.findById(order.seller).select("location").lean();
    const coords = sellerObj?.location?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      cust = { lat: coords[1], lng: coords[0] };
    } else {
      // Never invent a location (it used to default to Indore and was then
      // written into the order). Without a real destination the proximity
      // check cannot run, so stop and let support fix the address.
      const err = new Error(
        "Delivery location is missing for this order. Please contact support.",
      );
      err.statusCode = 422;
      err.code = "DELIVERY_LOCATION_MISSING";
      throw err;
    }
    await Order.updateOne(
      { _id: order._id },
      { $set: { "address.location": cust } }
    );
  }

  const d = distanceMeters(rider.lat, rider.lng, cust.lat, cust.lng);
  if (d > OTP_RADIUS_M()) {
    const err = new Error(
      `Delivery person must be within ${OTP_RADIUS_M()} meters of delivery location. Current distance: ${Math.round(d)}m`,
    );
    err.statusCode = 403;
    err.code = "PROXIMITY_OUT_OF_RANGE";
    throw err;
  }

  const redis = getRedisClient();
  if (redis) {
    try {
      const key = `otp_req:${orderId}`;
      const n = await redis.incr(key);
      if (n === 1) await redis.expire(key, 300);
      if (n > 3) {
        const err = new Error("OTP request rate limit exceeded");
        err.statusCode = 429;
        err.code = "OTP_RATE_LIMIT";
        throw err;
      }
    } catch (e) {
      if (e.statusCode === 429) throw e;
    }
  }

  const code = String(Math.floor(1000 + Math.random() * 9000)).padStart(4, "0");
  const codeHash = OrderOtp.hashCode(code);

  // Mark previous OTPs as consumed (legacy parity) instead of deleting,
  // so attempt history remains queryable for forensics.
  await OrderOtp.updateMany(
    { orderId, type: "delivery", consumedAt: null },
    { $set: { consumedAt: new Date() } },
  );

  const expiresAt = new Date(Date.now() + OTP_EXPIRY_MS());
  await OrderOtp.create({
    orderId,
    orderMongoId: order._id,
    type: "delivery",
    codeHash,
    code,
    expiresAt,
    attempts: 0,
    maxAttempts: 3,
    lastGeneratedAt: new Date(),
  });

  const customerId =
    order.customer && typeof order.customer.toString === "function"
      ? order.customer.toString()
      : order.customer;

  const otpPayload = {
    orderId,
    otp: code,
    code,
    expiresAt,
    deliveryPersonNearby: true,
  };

  emitToCustomer(customerId, { event: "order:otp", payload: otpPayload });
  emitToCustomer(customerId, {
    event: "delivery:otp:generated",
    payload: otpPayload,
  });
  // Mirror the legacy fan-out: clients that joined `order:<id>` (the
  // customer's open OrderDetailPage in particular) also expect to see
  // these events without subscribing to the personal room.
  emitToOrder(orderId, { event: "order:otp", payload: otpPayload });
  emitToOrder(orderId, {
    event: "delivery:otp:generated",
    payload: otpPayload,
  });
  emitOrderStatusUpdate(orderId, { otpSent: true }, order.customer);

  return { expiresAt, attemptsRemaining: 3, message: "OTP sent to customer" };
}

/**
 * Map a delivery-OTP storage code into an HTTP status. Mirrors the
 * historical mapping the legacy controller exposed to clients.
 */
function statusCodeForOtpError(errorCode) {
  switch (errorCode) {
    case "OTP_INVALID_FORMAT":
    case "INVALID_FORMAT":
      return 400;
    case "OTP_EXPIRED":
      return 401;
    case "OTP_MISMATCH":
      return 403;
    case "OTP_NOT_FOUND":
      return 404;
    case "OTP_CONSUMED":
      return 409;
    case "MAX_ATTEMPTS_EXCEEDED":
      return 423;
    default:
      return 500;
  }
}

export async function verifyHandoffOtpAndDeliver(deliveryId, orderId, code) {
  // Validate format up-front so the controller surfaces OTP_INVALID_FORMAT
  // exactly like the legacy endpoint did (frontend switches on this code).
  if (!code || typeof code !== "string") {
    const err = new Error("OTP is required");
    err.statusCode = 400;
    err.code = "OTP_INVALID_FORMAT";
    throw err;
  }
  if (!/^\d{4}$/.test(code)) {
    const err = new Error("OTP must be exactly 4 digits");
    err.statusCode = 400;
    err.code = "OTP_INVALID_FORMAT";
    throw err;
  }

  orderId = await requireCanonicalOrderId(orderId);
  const order = await Order.findOne({
    orderId,
    deliveryBoy: deliveryId,
  }).populate("customer", "name phone");

  if (!order) {
    const err = new Error("Order not found or not assigned to you");
    err.statusCode = 404;
    err.code = "UNAUTHORIZED_DELIVERY";
    throw err;
  }

  const isV2Out = order.workflowStatus === WORKFLOW_STATUS.OUT_FOR_DELIVERY;
  const isV1Out =
    (order.workflowVersion || 1) < 2 &&
    String(order.status || "").toLowerCase() === "out_for_delivery";
  if (!isV2Out && !isV1Out) {
    const err = new Error("Invalid state for delivery completion");
    err.statusCode = 409;
    err.code = "ORDER_NOT_READY";
    throw err;
  }

  // Load the most recent OTP record; do NOT filter on consumedAt so we
  // can return actionable OTP_CONSUMED instead of a generic OTP_NOT_FOUND.
  const otp = await OrderOtp.findOne({ orderId, type: "delivery" }).sort({
    lastGeneratedAt: -1,
    createdAt: -1,
  });

  if (!otp) {
    const err = new Error("No OTP has been generated for this order yet");
    err.statusCode = statusCodeForOtpError("OTP_NOT_FOUND");
    err.code = "OTP_NOT_FOUND";
    throw err;
  }

  if (otp.consumedAt) {
    const err = new Error("OTP has already been used. Please generate a new OTP.");
    err.statusCode = statusCodeForOtpError("OTP_CONSUMED");
    err.code = "OTP_CONSUMED";
    err.attemptsRemaining = 0;
    throw err;
  }

  if (otp.attempts >= otp.maxAttempts) {
    const err = new Error(
      "Maximum validation attempts exceeded. Supervisor intervention required.",
    );
    err.statusCode = statusCodeForOtpError("MAX_ATTEMPTS_EXCEEDED");
    err.code = "MAX_ATTEMPTS_EXCEEDED";
    err.attemptsRemaining = 0;
    throw err;
  }

  if (otp.expiresAt && otp.expiresAt < new Date()) {
    const err = new Error("OTP has expired. Please generate a new OTP.");
    err.statusCode = statusCodeForOtpError("OTP_EXPIRED");
    err.code = "OTP_EXPIRED";
    err.attemptsRemaining = otp.maxAttempts - otp.attempts;
    throw err;
  }

  const isMockAllowed =
    process.env.USE_MOCK_OTP === "true" ||
    process.env.USE_MOCK_OTP === "1" ||
    process.env.ALLOW_MOCK_DELIVERY_OTP === "true";
  const isMockMatch = isMockAllowed && String(code) === "1234";
  const match = Boolean((otp && OrderOtp.hashCode(String(code)) === otp.codeHash) || isMockMatch);
  if (!match) {
    if (otp) {
      otp.attempts += 1;
      await otp.save();
    }
    const err = new Error("Invalid OTP. Please try again.");
    err.statusCode = statusCodeForOtpError("OTP_MISMATCH");
    err.code = "OTP_MISMATCH";
    err.attemptsRemaining = otp ? (otp.maxAttempts - otp.attempts) : 0;
    throw err;
  }

  if (otp) {
    await OrderOtp.updateOne(
      { _id: otp._id },
      { $set: { consumedAt: new Date() } },
    );
  }

  const now = new Date();

  // Capture the rider's last-known coords so the OTP-validation event
  // carries the same audit trail the legacy controller persisted.
  let validationLocation = null;
  try {
    const delivery = await Delivery.findById(deliveryId).select("location");
    const coords = delivery?.location?.coordinates;
    if (Array.isArray(coords) && coords.length >= 2) {
      validationLocation = { lng: coords[0], lat: coords[1] };
    }
  } catch (e) {
    logger.warn("verifyHandoffOtpAndDeliver: rider location read failed", {
      scope: "verifyHandoffOtpAndDeliver",
      orderId,
      error: e.message,
    });
  }

  // For v2 orders we move the workflow state; for legacy v1 we just
  // flip the legacy `status`. The atomic guard prevents double-delivery
  // by including the expected pre-state in the filter.
  const updateFilter = isV2Out
    ? {
        orderId,
        workflowStatus: WORKFLOW_STATUS.OUT_FOR_DELIVERY,
        deliveryBoy: deliveryId,
      }
    : {
        orderId,
        status: "out_for_delivery",
        deliveryBoy: deliveryId,
      };

  const updateSet = {
    status: "delivered",
    deliveredAt: now,
    otpValidatedAt: now,
  };
  if (isV2Out) {
    updateSet.workflowStatus = WORKFLOW_STATUS.DELIVERED;
  }
  if (validationLocation) {
    updateSet.otpValidationLocation = validationLocation;
  }

  const updated = await Order.findOneAndUpdate(
    updateFilter,
    { $set: updateSet },
    { new: true },
  );

  if (!updated) {
    const err = new Error("Could not finalize delivery");
    err.statusCode = 409;
    err.code = "ORDER_NOT_READY";
    throw err;
  }

  if (!updated.customer) {
    logger.error("Customer field lost during delivery completion", {
      scope: "ORDER_BUG",
      orderId,
      _id: updated._id,
    });
    const err = new Error(
      "Order data integrity error: customer reference lost during update",
    );
    err.statusCode = 500;
    err.code = "ORDER_DATA_CORRUPT";
    throw err;
  }

  let settlementWarning = null;
  try {
    await applyDeliveredSettlement(updated, orderId);
  } catch (settlementError) {
    // Order is already marked delivered. Surface a warning instead of
    // failing the OTP call — finance can reconcile out-of-band.
    logger.error("Settlement failed after delivery", {
      scope: "verifyHandoffOtpAndDeliver",
      orderId,
      error: settlementError.message,
    });
    settlementWarning = {
      code: "FINANCE_SETTLEMENT_FAILED",
      message: settlementError.message,
    };
  }

  // Realtime tracking nodes for this order are no longer interesting —
  // drop them so the customer's live-map and the fleet view stop
  // showing this rider as "live on order".
  clearOrderTracking(orderId).catch(() => {});
  clearRiderPresence(deliveryId).catch(() => {});

  emitOrderStatusUpdate(
    orderId,
    { workflowStatus: WORKFLOW_STATUS.DELIVERED },
    updated.customer,
  );

  // Frontend-compat: customers + observers listen for "delivery:otp:validated"
  // to flip their UI to "Delivered". Emit to both the customer room and the
  // order room so any open client picks it up.
  const validatedPayload = {
    orderId,
    status: "delivered",
    deliveredAt: now.toISOString(),
  };
  emitToCustomer(updated.customer?._id || updated.customer, {
    event: "delivery:otp:validated",
    payload: validatedPayload,
  });
  emitToOrder(orderId, {
    event: "delivery:otp:validated",
    payload: validatedPayload,
  });

  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_DELIVERED, {
    orderId: updated.orderId,
    customerId: updated.customer,
    userId: updated.customer,
    deliveryId: updated.deliveryBoy,
    sellerId: updated.seller,
  });

  return {
    order: updated,
    orderId: updated.orderId,
    deliveredAt: now.toISOString(),
    warning: settlementWarning,
  };
}
