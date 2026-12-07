import crypto from "crypto";
import Order from "../../models/order.js";
import Seller from "../../models/seller.js";
import { WORKFLOW_STATUS, legacyStatusFromWorkflow } from "../../constants/orderWorkflow.js";
import { emitOrderStatusUpdate, emitToCustomer, emitToOrder, emitToSeller } from "../orderSocketEmitter.js";
import { emitNotificationEvent } from "../../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../../modules/notifications/notification.constants.js";
import { applyDeliveredSettlement } from "../orderSettlement.js";
import logger from "../logger.js";
import {
  cancelDelhiveryOrder,
  createDelhiveryOrder,
  getDelhiveryEnvironment,
  getDelhiveryWebhookApiKey,
  getDelhiveryWebhookUrl,
  isDelhiveryConfigured,
  trackDelhiveryOrder,
} from "./delhiveryClient.js";

/**
 * Hand-off of THIRD_PARTY orders to the delivery provider, and syncing the
 * provider's status back onto our order workflow.
 *
 * Life of a third-party order:
 *   seller accepts -> DELIVERY_SEARCH (no rider broadcast)
 *     -> seller marks Packed -> dispatchThirdPartyOrder(): Delhivery Create Order
 *     -> webhooks / polling: agent_assigned -> at_pickup -> out_for_delivery
 *        -> at_delivery -> order_delivered (settlement runs as usual)
 *   any cancellation on our side -> Delhivery Cancel Order
 *
 * Duplicate protection: a create call is only made after atomically moving
 * deliveryFulfillment.status to CREATING on an order that has no provider
 * order id yet. A create that times out is never retried automatically
 * (Delhivery may already have the order) — it waits for an admin.
 */

export const TP_STATUS = Object.freeze({
  NOT_SENT: "NOT_SENT",
  CREATING: "CREATING",
  CREATED: "CREATED",
  FAILED: "FAILED",
  ASSIGNED: "ASSIGNED",
  AT_PICKUP: "AT_PICKUP",
  OUT_FOR_DELIVERY: "OUT_FOR_DELIVERY",
  DELIVERED: "DELIVERED",
  CANCELLED: "CANCELLED",
  PROVIDER_CANCELLED: "PROVIDER_CANCELLED",
});

const TERMINAL = new Set([TP_STATUS.DELIVERED, TP_STATUS.CANCELLED]);
const MAX_EVENTS = 60;
const STALE_LOCK_MS = 2 * 60 * 1000;

const maxAutoAttempts = () => parseInt(process.env.DELHIVERY_MAX_AUTO_ATTEMPTS || "5", 10);
const pollIntervalMs = () => parseInt(process.env.DELHIVERY_POLL_INTERVAL_MS || "60000", 10);
const dropOtpEnabled = () => String(process.env.DELHIVERY_DROP_OTP || "true").toLowerCase() !== "false";

/* ---------------------------------------------------------------------------
 * Provider status -> our workflow
 * ------------------------------------------------------------------------- */

// rank only ever moves forward, so late / out-of-order webhooks are ignored
const FULFILMENT_STEPS = {
  pending: { rank: 1, tp: TP_STATUS.CREATED },
  searching_for_agent: { rank: 1, tp: TP_STATUS.CREATED },
  agent_assigned: { rank: 2, tp: TP_STATUS.ASSIGNED, workflow: WORKFLOW_STATUS.DELIVERY_ASSIGNED, riderStep: 1 },
  at_pickup: { rank: 3, tp: TP_STATUS.AT_PICKUP, workflow: WORKFLOW_STATUS.PICKUP_READY, riderStep: 2 },
  out_for_delivery: { rank: 4, tp: TP_STATUS.OUT_FOR_DELIVERY, workflow: WORKFLOW_STATUS.OUT_FOR_DELIVERY, riderStep: 3 },
  at_delivery: { rank: 5, tp: TP_STATUS.OUT_FOR_DELIVERY, workflow: WORKFLOW_STATUS.OUT_FOR_DELIVERY, riderStep: 4 },
  order_delivered: { rank: 6, tp: TP_STATUS.DELIVERED, workflow: WORKFLOW_STATUS.DELIVERED, riderStep: 4 },
};

const ORDER_STATE_FALLBACK = {
  creating: "pending",
  created: "searching_for_agent",
  assigned: "agent_assigned",
  inprogress: "out_for_delivery",
  delivered: "order_delivered",
};

export function normalizeFulfilmentStatus(data = {}) {
  const f = String(data.fulfilmentStatus || data.fulfillmentStatus || "").trim().toLowerCase();
  if (f === "cancelled" || f === "canceled") return "cancelled";
  if (/^at_stop\d+$/.test(f)) return "out_for_delivery";
  if (FULFILMENT_STEPS[f]) return f;
  const s = String(data.status || "").trim().toLowerCase();
  if (s === "cancelled" || s === "canceled") return "cancelled";
  return ORDER_STATE_FALLBACK[s] || null;
}

function rankOf(fulfilment) {
  return FULFILMENT_STEPS[fulfilment]?.rank || 0;
}

const WORKFLOW_RANK = {
  [WORKFLOW_STATUS.DELIVERY_SEARCH]: 1,
  [WORKFLOW_STATUS.DELIVERY_ASSIGNED]: 2,
  [WORKFLOW_STATUS.PICKUP_READY]: 3,
  [WORKFLOW_STATUS.OUT_FOR_DELIVERY]: 4,
  [WORKFLOW_STATUS.DELIVERED]: 6,
};

/* ---------------------------------------------------------------------------
 * Payload
 * ------------------------------------------------------------------------- */

const digits10 = (phone) => {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length > 10 ? d.slice(-10) : d;
};
const str = (v) => (v === undefined || v === null ? "" : String(v).trim());
const clip = (v, n = 200) => str(v).slice(0, n);

function geo(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln) || (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6)) return undefined;
  return { latitude: String(la), longitude: String(ln) };
}

function dropAddressLine(address = {}) {
  return clip(address.address || address.completeAddress || address.fullAddress || "Customer address");
}

export function buildDelhiveryCreatePayload(order, seller, { vehicleMode, dropOtp } = {}) {
  const coords = seller?.location?.coordinates;
  const pickupGeo = Array.isArray(coords) && coords.length >= 2 ? geo(coords[1], coords[0]) : undefined;
  const addr = order.address || {};
  const dropGeo = geo(addr.location?.lat, addr.location?.lng);

  const items = (order.items || []).map((i) => clip(`${i.name || "Item"} x${i.quantity || 1}`, 120));
  const total = Number(order.pricing?.total ?? order.paymentBreakdown?.grandTotal ?? 0);
  const prepaid =
    String(order.paymentMode || "").toUpperCase() !== "COD" ||
    ["PAID", "CAPTURED"].includes(String(order.paymentStatus || "").toUpperCase());

  const payload = {
    clientReferenceOrderId: order.orderId,
    serviceType: "local",
    vehicleMode: vehicleMode || "2-wheeler",
    paymentType: prepaid ? "PrePaid" : "COD",
    pickupDetails: {
      contactDetails: {
        shipperName: clip(seller?.shopName || seller?.name || "Meatyns Store", 100),
        countryCode: "+91",
        phoneNumber: digits10(seller?.phone),
      },
      address1: clip(seller?.address || seller?.shopName || "Store"),
      address2: clip(seller?.locality),
      city: clip(seller?.city),
      state: clip(seller?.state),
      pinCode: clip(seller?.pincode, 10),
      ...(pickupGeo ? { geoLocation: pickupGeo } : {}),
    },
    dropDetails: {
      contactDetails: {
        consigneeName: clip(addr.name || order.customer?.name || "Customer", 100),
        countryCode: "+91",
        phoneNumber: digits10(addr.phone || order.customer?.phone),
      },
      address1: dropAddressLine(addr),
      address2: clip(addr.landmark),
      city: clip(addr.city || seller?.city),
      state: clip(seller?.state),
      ...(dropGeo ? { geoLocation: dropGeo } : {}),
    },
    itemDetails: {
      description: items.length ? items : ["Meat order"],
      value: total > 0 ? Math.round(total * 100) / 100 : 1,
    },
    pickupInstructions: clip(`Meatyns order ${order.orderId}. Packed order ready at counter.`),
    deliveryInstructions: clip(addr.landmark ? `Landmark: ${addr.landmark}` : "Call customer on arrival."),
    metadata: { readyToShip: true },
  };

  // Drop out empty strings: Delhivery validates optional fields when present.
  for (const side of [payload.pickupDetails, payload.dropDetails]) {
    for (const k of Object.keys(side)) if (side[k] === "") delete side[k];
  }

  if (dropOtp) {
    payload.dropDetails.otpValue = dropOtp;
    payload.dropOtpConfig = { otpEnable: true, otpType: "CLIENT_GENERATED", otpValue: dropOtp };
  }

  const webhookUrl = getDelhiveryWebhookUrl();
  const apiKey = getDelhiveryWebhookApiKey();
  if (webhookUrl && apiKey) {
    payload.webhook = { url: webhookUrl, xApiKey: apiKey };
  }
  return payload;
}

/* ---------------------------------------------------------------------------
 * Helpers
 * ------------------------------------------------------------------------- */

function event(source, extra = {}) {
  return { source, at: new Date(), ...extra };
}

function pushEvent(evt) {
  return { "deliveryFulfillment.events": { $each: [evt], $slice: -MAX_EVENTS } };
}

function backoffMs(attempts) {
  return Math.min(30, 2 ** Math.max(0, attempts - 1)) * 60 * 1000; // 1,2,4,8,16,30 min
}

export function isThirdPartyOrder(order) {
  return order?.deliveryFulfillment?.mode === "THIRD_PARTY";
}

/* ---------------------------------------------------------------------------
 * Create (dispatch)
 * ------------------------------------------------------------------------- */

/**
 * Send one order to the provider. Safe to call many times / concurrently:
 * only the caller that wins the CREATING claim talks to Delhivery.
 * opts.manual = true (admin retry) also re-sends orders that need a manual check.
 */
export async function dispatchThirdPartyOrder(orderId, { source = "accept", manual = false } = {}) {
  if (!isDelhiveryConfigured()) {
    await Order.updateOne(
      { orderId, "deliveryFulfillment.mode": "THIRD_PARTY", "deliveryFulfillment.providerOrderId": null },
      {
        $set: {
          "deliveryFulfillment.status": TP_STATUS.FAILED,
          "deliveryFulfillment.lastError": "Delhivery API keys are not configured on the server",
          "deliveryFulfillment.nextRetryAt": new Date(Date.now() + 5 * 60 * 1000),
        },
      },
    );
    return { dispatched: false, reason: "NOT_CONFIGURED" };
  }

  const claimableStatuses = [null, TP_STATUS.NOT_SENT, TP_STATUS.FAILED, TP_STATUS.PROVIDER_CANCELLED];
  const claimFilter = {
    orderId,
    "deliveryFulfillment.mode": "THIRD_PARTY",
    "deliveryFulfillment.providerOrderId": null,
    "deliveryFulfillment.status": { $in: claimableStatuses },
    workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
  };
  if (!manual) {
    claimFilter["deliveryFulfillment.needsManualCheck"] = { $ne: true };
    claimFilter.status = "packed";
  }

  const now = new Date();
  const claimed = await Order.findOneAndUpdate(
    claimFilter,
    {
      $set: {
        "deliveryFulfillment.status": TP_STATUS.CREATING,
        "deliveryFulfillment.lockedAt": now,
        "deliveryFulfillment.provider": "delhivery",
        "deliveryFulfillment.environment": getDelhiveryEnvironment(),
        "deliveryFulfillment.nextRetryAt": null,
        "deliveryFulfillment.cancelSentAt": null,
      },
      $inc: { "deliveryFulfillment.attempts": 1 },
      $push: pushEvent(event(source, { status: TP_STATUS.CREATING, note: manual ? "manual retry" : undefined })),
    },
    { new: true },
  )
    .select("+deliveryFulfillment.dropOtp")
    .populate("customer", "name phone");

  if (!claimed) return { dispatched: false, reason: "NOT_CLAIMABLE" };

  const seller = await Seller.findById(claimed.seller)
    .select("shopName name phone address locality city state pincode location")
    .lean();

  // Keep the same drop OTP across retries so the customer never sees two codes.
  let dropOtp = claimed.deliveryFulfillment?.dropOtp || null;
  if (dropOtpEnabled() && !dropOtp) {
    dropOtp = String(crypto.randomInt(1000, 10000));
    await Order.updateOne({ _id: claimed._id }, { $set: { "deliveryFulfillment.dropOtp": dropOtp } });
  }

  const payload = buildDelhiveryCreatePayload(claimed, seller, {
    vehicleMode: claimed.deliveryFulfillment?.vehicleMode,
    dropOtp: dropOtpEnabled() ? dropOtp : null,
  });

  try {
    const { orderId: providerOrderId } = await createDelhiveryOrder(payload);
    const updated = await Order.findOneAndUpdate(
      { _id: claimed._id, "deliveryFulfillment.status": TP_STATUS.CREATING },
      {
        $set: {
          "deliveryFulfillment.status": TP_STATUS.CREATED,
          "deliveryFulfillment.providerOrderId": providerOrderId,
          "deliveryFulfillment.fulfilmentStatus": "pending",
          "deliveryFulfillment.createdAt": new Date(),
          "deliveryFulfillment.lockedAt": null,
          "deliveryFulfillment.lastError": null,
          "deliveryFulfillment.needsManualCheck": false,
        },
        $push: pushEvent(event(source, { status: TP_STATUS.CREATED, note: providerOrderId })),
      },
      { new: true },
    );
    logger.info("Third-party order created", { orderId, provider: "delhivery", providerOrderId });

    // Order cancelled on our side while the create call was in flight.
    const latest = await Order.findById(claimed._id).select("workflowStatus status").lean();
    if (latest && (latest.workflowStatus === WORKFLOW_STATUS.CANCELLED || latest.status === "cancelled")) {
      await cancelThirdPartyForOrder(claimed._id, { reason: "service is no longer required", source: "auto" });
      return { dispatched: true, providerOrderId, cancelledAfterCreate: true };
    }

    emitToSeller(String(claimed.seller), {
      event: "order:third_party_update",
      payload: { orderId, provider: "delhivery", status: TP_STATUS.CREATED },
    });

    // Fetch tracking link + fare right away (non-fatal).
    refreshThirdPartyOrder(updated || claimed, { source: "create" }).catch(() => {});
    return { dispatched: true, providerOrderId };
  } catch (err) {
    const attempts = claimed.deliveryFulfillment?.attempts || 1;
    const autoRetry = err.retryable && !err.ambiguous && attempts < maxAutoAttempts();
    await Order.updateOne(
      { _id: claimed._id, "deliveryFulfillment.status": TP_STATUS.CREATING },
      {
        $set: {
          "deliveryFulfillment.status": TP_STATUS.FAILED,
          "deliveryFulfillment.lockedAt": null,
          "deliveryFulfillment.lastError": String(err.message || err).slice(0, 500),
          "deliveryFulfillment.needsManualCheck": Boolean(err.ambiguous),
          "deliveryFulfillment.nextRetryAt": autoRetry ? new Date(Date.now() + backoffMs(attempts)) : null,
        },
        $push: pushEvent(event(source, { status: TP_STATUS.FAILED, note: String(err.message || err).slice(0, 300) })),
      },
    );
    logger.error("Third-party order create failed", {
      orderId,
      provider: "delhivery",
      status: err.status,
      ambiguous: err.ambiguous,
      autoRetry,
      error: err.message,
    });
    emitToSeller(String(claimed.seller), {
      event: "order:third_party_update",
      payload: { orderId, provider: "delhivery", status: TP_STATUS.FAILED, error: err.message },
    });
    return { dispatched: false, reason: "API_ERROR", error: err.message, autoRetry };
  }
}

/* ---------------------------------------------------------------------------
 * Status sync (webhook + polling)
 * ------------------------------------------------------------------------- */

function partnerFrom(data) {
  const p = data?.partnerInfo;
  if (!p) return null;
  const mobile = p.mobile?.mobileNumber ? String(p.mobile.mobileNumber) : "";
  return {
    name: p.name || null,
    phone: mobile || null,
    vehicleNumber: p.vehicleNumber || null,
    vehicleType: p.vehicleType || null,
    lat: Number.isFinite(Number(p.location?.lat)) ? Number(p.location.lat) : null,
    lng: Number.isFinite(Number(p.location?.long ?? p.location?.lng)) ? Number(p.location.long ?? p.location.lng) : null,
    updatedAt: new Date(),
  };
}

async function finishDelivered(order) {
  try {
    await applyDeliveredSettlement(order, order.orderId);
  } catch (e) {
    logger.error("Settlement failed after third-party delivery", { orderId: order.orderId, error: e.message });
  }
  const payload = { orderId: order.orderId, status: "delivered", deliveredAt: new Date().toISOString() };
  emitToCustomer(order.customer?._id || order.customer, { event: "delivery:otp:validated", payload });
  emitToOrder(order.orderId, { event: "delivery:otp:validated", payload });
  emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_DELIVERED, {
    orderId: order.orderId,
    customerId: order.customer,
    userId: order.customer,
    sellerId: order.seller,
  });
}

async function handleProviderCancelled(order, data, source) {
  const df = order.deliveryFulfillment || {};
  const weAsked = Boolean(df.cancelRequestedAt) || order.workflowStatus === WORKFLOW_STATUS.CANCELLED || order.status === "cancelled";
  const note = data?.cancellationReason ? String(data.cancellationReason).slice(0, 200) : undefined;

  if (weAsked) {
    await Order.updateOne(
      { _id: order._id },
      {
        $set: { "deliveryFulfillment.status": TP_STATUS.CANCELLED, "deliveryFulfillment.providerStatus": "cancelled", "deliveryFulfillment.fulfilmentStatus": "cancelled", "deliveryFulfillment.lastSyncedAt": new Date() },
        $push: pushEvent(event(source, { status: TP_STATUS.CANCELLED, fulfilmentStatus: "cancelled", note })),
      },
    );
    return { applied: true, status: TP_STATUS.CANCELLED };
  }

  // Delhivery cancelled on its own (e.g. no rider). Keep the customer order;
  // move it back to "waiting for delivery" so admin/seller can re-send it.
  const prePickup = [WORKFLOW_STATUS.DELIVERY_SEARCH, WORKFLOW_STATUS.DELIVERY_ASSIGNED, WORKFLOW_STATUS.PICKUP_READY];
  const set = {
    "deliveryFulfillment.status": TP_STATUS.PROVIDER_CANCELLED,
    "deliveryFulfillment.providerStatus": "cancelled",
    "deliveryFulfillment.fulfilmentStatus": "cancelled",
    "deliveryFulfillment.lastError": `Cancelled by Delhivery${note ? `: ${note}` : ""}`,
    "deliveryFulfillment.providerOrderId": null,
    "deliveryFulfillment.partner": null,
    "deliveryFulfillment.trackingUrl": null,
    "deliveryFulfillment.lastSyncedAt": new Date(),
  };
  if (prePickup.includes(order.workflowStatus)) {
    set.workflowStatus = WORKFLOW_STATUS.DELIVERY_SEARCH;
    set.status = order.status === "packed" ? "packed" : legacyStatusFromWorkflow(WORKFLOW_STATUS.DELIVERY_SEARCH);
  }
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, "deliveryFulfillment.providerOrderId": df.providerOrderId },
    {
      $set: set,
      $addToSet: { "deliveryFulfillment.previousProviderOrderIds": df.providerOrderId },
      $push: pushEvent(event(source, { status: TP_STATUS.PROVIDER_CANCELLED, fulfilmentStatus: "cancelled", note })),
    },
    { new: true },
  );
  if (updated) {
    logger.warn("Third-party order cancelled by provider", { orderId: order.orderId, providerOrderId: df.providerOrderId, note });
    emitToSeller(String(order.seller), {
      event: "order:third_party_update",
      payload: { orderId: order.orderId, provider: "delhivery", status: TP_STATUS.PROVIDER_CANCELLED, error: set["deliveryFulfillment.lastError"] },
    });
    emitOrderStatusUpdate(order.orderId, { workflowStatus: updated.workflowStatus, thirdPartyStatus: TP_STATUS.PROVIDER_CANCELLED }, order.customer);
  }
  return { applied: Boolean(updated), status: TP_STATUS.PROVIDER_CANCELLED };
}

/**
 * Apply one provider status snapshot (webhook body or Track API data) to our order.
 * Returns { applied, reason?, workflowStatus? }.
 */
export async function applyProviderUpdate(data, { source = "webhook" } = {}) {
  const providerOrderId = data?.orderId ? String(data.orderId) : null;
  if (!providerOrderId) return { applied: false, reason: "NO_ORDER_ID" };

  const order = await Order.findOne({ "deliveryFulfillment.providerOrderId": providerOrderId });
  if (!order) {
    const old = await Order.exists({ "deliveryFulfillment.previousProviderOrderIds": providerOrderId });
    return { applied: false, reason: old ? "STALE_PROVIDER_ORDER" : "ORDER_NOT_FOUND" };
  }

  const fulfilment = normalizeFulfilmentStatus(data);
  const df = order.deliveryFulfillment || {};
  const now = new Date();

  if (fulfilment === "cancelled") {
    if (df.status === TP_STATUS.CANCELLED) return { applied: false, reason: "ALREADY_CANCELLED" };
    return handleProviderCancelled(order, data, source);
  }

  // Always keep tracking info fresh.
  const baseSet = { "deliveryFulfillment.lastSyncedAt": now };
  if (data.trackingUrl) baseSet["deliveryFulfillment.trackingUrl"] = String(data.trackingUrl);
  if (data.status) baseSet["deliveryFulfillment.providerStatus"] = String(data.status);
  const fare = Number(data.fareDetails?.estimatedFareDetails?.amount);
  if (Number.isFinite(fare)) baseSet["deliveryFulfillment.estimatedFare"] = fare;
  const partner = partnerFrom(data);
  if (partner) baseSet["deliveryFulfillment.partner"] = partner;

  const step = fulfilment ? FULFILMENT_STEPS[fulfilment] : null;
  const prevRank = rankOf(df.fulfilmentStatus);
  const isForward = step && step.rank > prevRank;
  const orderClosed =
    order.workflowStatus === WORKFLOW_STATUS.CANCELLED ||
    order.status === "cancelled" ||
    order.workflowStatus === WORKFLOW_STATUS.DELIVERED;

  if (!isForward || orderClosed) {
    await Order.updateOne({ _id: order._id }, { $set: baseSet });
    if (orderClosed && step && order.status === "cancelled" && !TERMINAL.has(df.status) && df.providerOrderId) {
      // Provider is still moving an order we cancelled — ask again.
      cancelThirdPartyForOrder(order._id, { reason: "service is no longer required", source: "auto" }).catch(() => {});
    }
    return { applied: false, reason: orderClosed ? "ORDER_CLOSED" : "NOT_FORWARD" };
  }

  const set = {
    ...baseSet,
    "deliveryFulfillment.fulfilmentStatus": fulfilment,
    "deliveryFulfillment.status": step.tp,
  };

  const currentWfRank = WORKFLOW_RANK[order.workflowStatus] || 0;
  const moveWorkflow = step.workflow && WORKFLOW_RANK[step.workflow] > currentWfRank;
  if (moveWorkflow) {
    set.workflowStatus = step.workflow;
    const keepPacked =
      order.status === "packed" &&
      [WORKFLOW_STATUS.DELIVERY_ASSIGNED, WORKFLOW_STATUS.PICKUP_READY].includes(step.workflow);
    set.status = keepPacked ? "packed" : legacyStatusFromWorkflow(step.workflow);
    if (step.workflow === WORKFLOW_STATUS.DELIVERED) set.orderStatus = "delivered";
    if (step.rank >= 2 && !order.assignedAt) set.assignedAt = now;
    if (step.rank >= 3 && !order.pickupReadyAt) set.pickupReadyAt = now;
    if (step.rank >= 4 && !order.outForDeliveryAt) {
      set.outForDeliveryAt = now;
      set.pickupConfirmedAt = now;
    }
    if (step.workflow === WORKFLOW_STATUS.DELIVERED) set.deliveredAt = now;
  }
  if (step.riderStep && step.riderStep > (order.deliveryRiderStep || 0)) set.deliveryRiderStep = step.riderStep;

  // Guard on the previous provider step so two webhooks can't both apply.
  const updated = await Order.findOneAndUpdate(
    {
      _id: order._id,
      "deliveryFulfillment.providerOrderId": providerOrderId,
      "deliveryFulfillment.fulfilmentStatus": df.fulfilmentStatus ?? null,
      status: { $ne: "cancelled" },
      workflowStatus: { $nin: [WORKFLOW_STATUS.CANCELLED, WORKFLOW_STATUS.DELIVERED] },
    },
    {
      $set: set,
      $push: pushEvent(event(source, { status: step.tp, fulfilmentStatus: fulfilment })),
    },
    { new: true },
  );
  if (!updated) return { applied: false, reason: "CONCURRENT_UPDATE" };

  logger.info("Third-party status applied", {
    orderId: order.orderId,
    providerOrderId,
    fulfilment,
    workflowStatus: updated.workflowStatus,
    source,
  });

  emitToSeller(String(order.seller), {
    event: "order:third_party_update",
    payload: { orderId: order.orderId, provider: "delhivery", status: step.tp, fulfilmentStatus: fulfilment },
  });

  if (moveWorkflow) {
    emitOrderStatusUpdate(
      order.orderId,
      { workflowStatus: updated.workflowStatus, thirdPartyStatus: step.tp },
      order.customer,
    );
    if (step.workflow === WORKFLOW_STATUS.PICKUP_READY) {
      emitNotificationEvent(NOTIFICATION_EVENTS.ORDER_PACKED, {
        orderId: order.orderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
      });
    } else if (step.workflow === WORKFLOW_STATUS.OUT_FOR_DELIVERY && currentWfRank < 4) {
      emitNotificationEvent(NOTIFICATION_EVENTS.OUT_FOR_DELIVERY, {
        orderId: order.orderId,
        customerId: order.customer,
        userId: order.customer,
        sellerId: order.seller,
      });
    } else if (step.workflow === WORKFLOW_STATUS.DELIVERED) {
      await finishDelivered(updated);
    }
  }

  return { applied: true, workflowStatus: updated.workflowStatus, fulfilment };
}

/** Pull the latest status from the Track API and apply it. */
export async function refreshThirdPartyOrder(orderOrId, { source = "poll" } = {}) {
  const order =
    typeof orderOrId === "object" && orderOrId?.deliveryFulfillment
      ? orderOrId
      : await Order.findOne(typeof orderOrId === "string" ? { orderId: orderOrId } : { _id: orderOrId }).lean();
  const providerOrderId = order?.deliveryFulfillment?.providerOrderId;
  if (!providerOrderId) return { applied: false, reason: "NOT_DISPATCHED" };
  try {
    const data = await trackDelhiveryOrder(providerOrderId);
    return applyProviderUpdate({ ...data, orderId: data?.orderId || providerOrderId }, { source });
  } catch (err) {
    await Order.updateOne(
      { _id: order._id },
      { $set: { "deliveryFulfillment.lastSyncedAt": new Date(), "deliveryFulfillment.lastError": `Track: ${String(err.message).slice(0, 300)}` } },
    );
    logger.warn("Third-party track failed", { orderId: order.orderId, providerOrderId, error: err.message });
    return { applied: false, reason: "API_ERROR", error: err.message };
  }
}

/* ---------------------------------------------------------------------------
 * Cancel
 * ------------------------------------------------------------------------- */

/**
 * Cancel the provider order of an order we cancelled. Never throws: our own
 * cancellation must succeed even when Delhivery is down (the failure is
 * stored on the order for admin follow-up).
 */
export async function cancelThirdPartyForOrder(orderOrId, { reason = "service is no longer required", source = "cancel" } = {}) {
  try {
    const id = typeof orderOrId === "object" && orderOrId?._id ? orderOrId._id : orderOrId;
    const order = await Order.findById(id).select("orderId deliveryFulfillment").lean();
    const df = order?.deliveryFulfillment;
    if (!df || df.mode !== "THIRD_PARTY") return { cancelled: false, reason: "NOT_THIRD_PARTY" };
    if (TERMINAL.has(df.status)) return { cancelled: false, reason: "ALREADY_CLOSED" };

    if (!df.providerOrderId) {
      // Never reached Delhivery (or the create is still running — the
      // dispatcher re-checks after create and cancels then).
      if (df.status !== TP_STATUS.CREATING) {
        await Order.updateOne(
          { _id: order._id, "deliveryFulfillment.providerOrderId": null, "deliveryFulfillment.status": { $ne: TP_STATUS.CREATING } },
          {
            $set: { "deliveryFulfillment.status": TP_STATUS.CANCELLED, "deliveryFulfillment.nextRetryAt": null, "deliveryFulfillment.cancelRequestedAt": new Date() },
            $push: pushEvent(event(source, { status: TP_STATUS.CANCELLED, note: "cancelled before reaching provider" })),
          },
        );
      } else {
        await Order.updateOne({ _id: order._id }, { $set: { "deliveryFulfillment.cancelRequestedAt": new Date() } });
      }
      return { cancelled: true, reason: "NOT_SENT" };
    }

    // Claim the cancel so two callers don't send it to the provider twice.
    // A claim older than a minute is treated as dead and may be taken again.
    const sentAt = new Date();
    const claim = await Order.updateOne(
      {
        _id: order._id,
        $or: [
          { "deliveryFulfillment.cancelSentAt": null },
          { "deliveryFulfillment.cancelSentAt": { $lte: new Date(sentAt.getTime() - 60 * 1000) } },
        ],
      },
      { $set: { "deliveryFulfillment.cancelRequestedAt": sentAt, "deliveryFulfillment.cancelSentAt": sentAt } },
    );
    if (!claim.modifiedCount) return { cancelled: false, reason: "ALREADY_REQUESTED" };
    try {
      await cancelDelhiveryOrder(df.providerOrderId, reason);
    } catch (err) {
      // Release the claim so the next attempt can retry at once.
      await Order.updateOne({ _id: order._id }, { $set: { "deliveryFulfillment.cancelSentAt": null } });
      throw err;
    }
    await Order.updateOne(
      { _id: order._id },
      {
        $set: { "deliveryFulfillment.status": TP_STATUS.CANCELLED, "deliveryFulfillment.lastError": null },
        $push: pushEvent(event(source, { status: TP_STATUS.CANCELLED, note: reason })),
      },
    );
    logger.info("Third-party order cancelled", { orderId: order.orderId, providerOrderId: df.providerOrderId });
    return { cancelled: true };
  } catch (err) {
    logger.error("Third-party cancel failed", { error: err.message });
    try {
      const id = typeof orderOrId === "object" && orderOrId?._id ? orderOrId._id : orderOrId;
      await Order.updateOne(
        { _id: id },
        {
          $set: { "deliveryFulfillment.lastError": `Cancel failed: ${String(err.message).slice(0, 300)}` },
          $push: pushEvent(event(source, { status: "CANCEL_FAILED", note: String(err.message).slice(0, 300) })),
        },
      );
    } catch {
      /* ignore */
    }
    return { cancelled: false, reason: "API_ERROR", error: err.message };
  }
}

/* ---------------------------------------------------------------------------
 * Background sweep (retries + polling fallback for missed webhooks)
 * ------------------------------------------------------------------------- */

export async function runThirdPartyDeliverySweep() {
  if (!isDelhiveryConfigured()) return { skipped: "NOT_CONFIGURED" };
  const now = new Date();
  const summary = { staleLocks: 0, dispatched: 0, polled: 0 };

  // 1. A create that started > 2 min ago and never finished (process died):
  //    outcome unknown, so park it for a manual check instead of re-sending.
  const stale = await Order.updateMany(
    {
      "deliveryFulfillment.mode": "THIRD_PARTY",
      "deliveryFulfillment.status": TP_STATUS.CREATING,
      "deliveryFulfillment.lockedAt": { $lte: new Date(now.getTime() - STALE_LOCK_MS) },
    },
    {
      $set: {
        "deliveryFulfillment.status": TP_STATUS.FAILED,
        "deliveryFulfillment.needsManualCheck": true,
        "deliveryFulfillment.lockedAt": null,
        "deliveryFulfillment.lastError": "Create request did not finish. Check the Delhivery dashboard, then retry.",
      },
    },
  );
  summary.staleLocks = stale.modifiedCount || 0;

  // 2. Packed orders waiting to be sent: never sent (dispatch lost) or due for retry.
  const due = await Order.find({
    "deliveryFulfillment.mode": "THIRD_PARTY",
    workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
    status: "packed",
    "deliveryFulfillment.providerOrderId": null,
    "deliveryFulfillment.needsManualCheck": { $ne: true },
    $or: [
      { "deliveryFulfillment.status": { $in: [null, TP_STATUS.NOT_SENT] }, sellerAcceptedAt: { $lte: new Date(now.getTime() - 30000) } },
      {
        "deliveryFulfillment.status": TP_STATUS.FAILED,
        "deliveryFulfillment.nextRetryAt": { $lte: now },
        "deliveryFulfillment.attempts": { $lt: maxAutoAttempts() },
      },
    ],
  })
    .select("orderId")
    .limit(20)
    .lean();
  for (const row of due) {
    const r = await dispatchThirdPartyOrder(row.orderId, { source: "retry" });
    if (r.dispatched) summary.dispatched += 1;
  }

  // 3. Poll active orders whose last sync is older than the poll interval.
  const active = await Order.find({
    "deliveryFulfillment.mode": "THIRD_PARTY",
    "deliveryFulfillment.providerOrderId": { $type: "string" },
    "deliveryFulfillment.status": { $nin: [TP_STATUS.DELIVERED, TP_STATUS.CANCELLED, TP_STATUS.PROVIDER_CANCELLED] },
    $or: [
      { "deliveryFulfillment.lastSyncedAt": null },
      { "deliveryFulfillment.lastSyncedAt": { $lte: new Date(now.getTime() - pollIntervalMs()) } },
    ],
  })
    .sort({ "deliveryFulfillment.lastSyncedAt": 1 })
    .limit(50)
    .lean();
  for (const order of active) {
    await refreshThirdPartyOrder(order, { source: "poll" });
    summary.polled += 1;
  }
  return summary;
}
