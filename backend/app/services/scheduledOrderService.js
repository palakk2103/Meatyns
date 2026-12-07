import Order from "../models/order.js";
import Admin from "../models/admin.js";
import { WORKFLOW_STATUS } from "../constants/orderWorkflow.js";
import { emitToSeller } from "./orderSocketEmitter.js";
import { emitNotificationEvent } from "../modules/notifications/notification.emitter.js";
import { NOTIFICATION_EVENTS } from "../modules/notifications/notification.constants.js";
import logger from "./logger.js";

/**
 * Advance (SCHEDULED) orders accepted well before their slot are held in
 * SELLER_ACCEPTED: no rider search and no third-party hand-off. One hour
 * before the slot the seller is reminded; accepting that reminder releases
 * the order into the normal flow. If it is still unanswered 30 minutes before
 * the slot, admins are alerted so they can call the store. After release, an
 * advance order that finds no rider is not cancelled; admins are alerted.
 */

export const scheduledLeadMs = () =>
  parseInt(process.env.SCHEDULED_PREP_LEAD_MINUTES || "60", 10) * 60 * 1000;

const adminAlertMs = () =>
  parseInt(process.env.SCHEDULED_ADMIN_ALERT_MINUTES || "30", 10) * 60 * 1000;

/** Slot start as a Date (slots are in IST), or null when the order has none. */
export function slotStartAt(order) {
  if (order?.deliveryMethod !== "SCHEDULED") return null;
  if (!order.scheduledDate || !order.scheduledStartTime) return null;
  const at = new Date(`${order.scheduledDate}T${order.scheduledStartTime}:00+05:30`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** True while it is still too early to start on this order. */
export function isBeforePrepWindow(order, now = new Date()) {
  const start = slotStartAt(order);
  return Boolean(start) && now.getTime() < start.getTime() - scheduledLeadMs();
}

const heldFilter = () => ({
  workflowStatus: WORKFLOW_STATUS.SELLER_ACCEPTED,
  deliveryMethod: "SCHEDULED",
  status: { $ne: "cancelled" },
});

/** Held orders of one seller whose reminder time has come. */
export async function listDueScheduledOrders(sellerId, now = new Date()) {
  const held = await Order.find({ seller: sellerId, ...heldFilter() })
    .select(
      "orderId items address pricing paymentMode deliveryMethod scheduledDate scheduledStartTime scheduledEndTime timeSlot createdAt customer",
    )
    .populate("customer", "name phone")
    .sort({ scheduledDate: 1, scheduledStartTime: 1 })
    .lean();
  return held.filter((o) => !isBeforePrepWindow(o, now));
}

const isAdminAlertDue = (order, now) => {
  const start = slotStartAt(order);
  return Boolean(start) && now.getTime() >= start.getTime() - adminAlertMs();
};

const ADMIN_LIST_FIELDS =
  "orderId seller address pricing deliveryMethod scheduledDate scheduledStartTime scheduledEndTime timeSlot createdAt";

/**
 * Orders an admin should act on: advance orders not started by the store close
 * to their slot, and any order (instant or advance) still without a rider.
 */
export async function listUnconfirmedScheduledOrders(now = new Date()) {
  const find = (filter) =>
    Order.find(filter)
      .select(ADMIN_LIST_FIELDS)
      .populate("seller", "shopName name phone city")
      .sort({ scheduledDate: 1, scheduledStartTime: 1 })
      .lean();
  const [held, riderless] = await Promise.all([
    find(heldFilter()),
    find({
      workflowStatus: WORKFLOW_STATUS.DELIVERY_SEARCH,
      scheduledRiderAlertAt: { $ne: null },
      deliveryBoy: null,
      status: { $ne: "cancelled" },
    }),
  ]);
  return [
    ...riderless.map((o) => ({ ...o, problem: "NO_RIDER" })),
    ...held.filter((o) => isAdminAlertDue(o, now)).map((o) => ({ ...o, problem: "NOT_STARTED" })),
  ];
}

/** Push to admins, once per order, when no rider has taken it. */
export async function alertAdminsNoRider(order, now = new Date()) {
  const claimed = await Order.updateOne(
    { _id: order._id, scheduledRiderAlertAt: null },
    { $set: { scheduledRiderAlertAt: now } },
  );
  if (!claimed.modifiedCount) return false;
  const adminIds = (await Admin.find().select("_id").lean()).map((a) => a._id);
  emitNotificationEvent(NOTIFICATION_EVENTS.SCHEDULED_ORDER_UNCONFIRMED, {
    orderId: order.orderId,
    adminIds,
    noRider: true,
    instant: order.deliveryMethod !== "SCHEDULED",
    // Own dedupe key, so it is not dropped as a repeat of the "not started" alert.
    messageId: `scheduled-no-rider:${order.orderId}`,
    timeSlot: order.timeSlot,
  });
  logger.warn("Order has no rider yet", { orderId: order.orderId });
  return true;
}

/** Push to admins, once per order. Run by the order job. */
export async function sendUnconfirmedAdminAlerts(now = new Date()) {
  const held = await Order.find({ ...heldFilter(), scheduledAdminAlertAt: null })
    .select("orderId seller deliveryMethod scheduledDate scheduledStartTime timeSlot")
    .populate("seller", "shopName phone")
    .lean();
  const due = held.filter((o) => isAdminAlertDue(o, now));
  if (!due.length) return 0;
  const adminIds = (await Admin.find().select("_id").lean()).map((a) => a._id);

  let sent = 0;
  for (const order of due) {
    const claimed = await Order.updateOne(
      { _id: order._id, scheduledAdminAlertAt: null },
      { $set: { scheduledAdminAlertAt: now } },
    );
    if (!claimed.modifiedCount) continue;
    emitNotificationEvent(NOTIFICATION_EVENTS.SCHEDULED_ORDER_UNCONFIRMED, {
      orderId: order.orderId,
      adminIds,
      shopName: order.seller?.shopName,
      shopPhone: order.seller?.phone,
      timeSlot: order.timeSlot,
    });
    sent += 1;
  }
  if (sent) logger.warn("Advance orders not started by store", { sent });
  return sent;
}

/** Push + socket reminder, once per order. Run by the order job. */
export async function sendDueScheduledReminders(now = new Date()) {
  const held = await Order.find({ ...heldFilter(), scheduledReminderSentAt: null })
    .select("orderId seller deliveryMethod scheduledDate scheduledStartTime timeSlot createdAt")
    .lean();

  let sent = 0;
  for (const order of held) {
    if (isBeforePrepWindow(order, now)) continue;
    const claimed = await Order.updateOne(
      { _id: order._id, scheduledReminderSentAt: null },
      { $set: { scheduledReminderSentAt: now } },
    );
    if (!claimed.modifiedCount) continue;

    emitToSeller(String(order.seller), {
      event: "order:new",
      payload: { orderId: order.orderId, scheduledReminder: true },
    });
    emitNotificationEvent(NOTIFICATION_EVENTS.NEW_ORDER, {
      orderId: order.orderId,
      sellerId: order.seller,
      // Own dedupe key, so it is not dropped as a repeat of the booking alert.
      messageId: `scheduled-reminder:${order.orderId}`,
      scheduledReminder: true,
      scheduledDate: order.scheduledDate,
      timeSlot: order.timeSlot,
    });
    sent += 1;
  }
  if (sent) logger.info("Scheduled order reminders sent", { sent });
  return sent;
}
