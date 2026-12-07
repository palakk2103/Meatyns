/**
 * COD cash goes from the delivery partner to the order's outlet (seller).
 *
 *   1. Rider delivers a COD order: cash is on the rider (existing flow,
 *      order.paymentBreakdown.codPendingAmount = gross - rider payout).
 *   2. Rider hands one outlet's cash to that outlet -> CodHandover
 *      PENDING_SELLER. Cash is still counted on the rider.
 *   3. Seller confirms -> cash moves to the seller. Per order the seller keeps
 *      `sellerShare` (its pending payout for that order is cancelled, so it
 *      is not paid twice) and owes the admin `adminShare` (commission + fees).
 *      Seller says "not received" -> DISPUTED; admin decides.
 *   4. Admin requests the seller's due -> SellerCodRequest; the seller pays
 *      it online (Razorpay), or the admin records a payment made outside the
 *      app. The payment is applied to orders oldest first.
 *
 * The seller-held admin share is kept on the seller wallet's `cashInHand`
 * (no ledger rows, matching how rider cashInHand is kept out of the
 * wallet/ledger verifier). Admin wallet credits do write ledger rows.
 */

import crypto from "crypto";
import mongoose from "mongoose";
import Order from "../../models/order.js";
import Seller from "../../models/seller.js";
import Transaction from "../../models/transaction.js";
import Notification from "../../models/notification.js";
import Payout from "../../models/payout.js";
import FinanceAuditLog from "../../models/financeAuditLog.js";
import CodHandover, { COD_HANDOVER_STATUS } from "../../models/codHandover.js";
import SellerCodRequest, { SELLER_COD_REQUEST_STATUS } from "../../models/sellerCodRequest.js";
import {
  OWNER_TYPE,
  PAYOUT_TYPE,
  PAYOUT_STATUS,
  LEDGER_TRANSACTION_TYPE,
  LEDGER_DIRECTION,
  FINANCE_AUDIT_ACTION,
} from "../../constants/finance.js";
import { updateCashInHand, creditWallet } from "./walletService.js";
import { createLedgerEntry } from "./ledgerService.js";
import { cancelPendingPayoutForOrder } from "./payoutService.js";
import { RazorpayAdapter } from "../payment/providers/razorpay.adapter.js";
import { buildKey, invalidate } from "../cacheService.js";
import { roundCurrency } from "../../utils/money.js";
import logger from "../logger.js";

const RUPEE = "₹";

function svcErr(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function toObjectId(rawId, label = "id") {
  if (rawId == null || !mongoose.Types.ObjectId.isValid(String(rawId))) {
    throw svcErr(`Invalid ${label}`, 400);
  }
  return new mongoose.Types.ObjectId(String(rawId));
}

const money = (n) => `${RUPEE}${roundCurrency(n || 0).toLocaleString("en-IN")}`;

async function notify(recipient, recipientModel, title, message, data = {}) {
  try {
    await Notification.create({ recipient, recipientModel, title, message, type: "payment", data });
  } catch (error) {
    logger.warn("COD notification failed", { recipientModel, error: error.message });
  }
}

async function invalidateRiderCaches(deliveryBoyId) {
  const id = String(deliveryBoyId);
  await Promise.all([
    invalidate(buildKey("delivery", "codSummary", id)),
    invalidate(buildKey("delivery", "stats", id)),
  ]).catch(() => {});
}

/** Rider still holds the cash of this order and has not started a handover. */
const RIDER_DUE_FILTER = {
  paymentMode: "COD",
  status: { $ne: "cancelled" },
  orderStatus: { $ne: "cancelled" },
  "financeFlags.codMarkedCollected": true,
  "paymentBreakdown.codPendingAmount": { $gt: 0 },
  "codSellerSettlement.status": { $exists: false },
};

function sellerCard(seller) {
  if (!seller) return null;
  const [lng, lat] = Array.isArray(seller.location?.coordinates) ? seller.location.coordinates : [];
  return {
    id: String(seller._id),
    name: seller.shopName || seller.name || "Outlet",
    ownerName: seller.name || "",
    phone: seller.phone || "",
    address: [seller.address, seller.locality, seller.city, seller.pincode].filter(Boolean).join(", "),
    lat: Number.isFinite(lat) && lat !== 0 ? lat : null,
    lng: Number.isFinite(lng) && lng !== 0 ? lng : null,
  };
}

/* ============================================================
   RIDER
   ============================================================ */

/** What the rider owes each outlet, and what is waiting for confirmation. */
export async function getRiderCodByOutlet(rawRiderId) {
  const riderId = toObjectId(rawRiderId, "delivery partner id");

  const [dueOrders, openHandovers, recentDone] = await Promise.all([
    Order.find({ deliveryBoy: riderId, seller: { $ne: null }, ...RIDER_DUE_FILTER })
      .select("orderId seller paymentBreakdown.codPendingAmount paymentBreakdown.grandTotal deliveredAt createdAt")
      .sort({ createdAt: 1 })
      .lean(),
    CodHandover.find({
      deliveryBoy: riderId,
      status: { $in: [COD_HANDOVER_STATUS.PENDING_SELLER, COD_HANDOVER_STATUS.DISPUTED] },
    })
      .sort({ createdAt: -1 })
      .lean(),
    CodHandover.find({ deliveryBoy: riderId, status: COD_HANDOVER_STATUS.CONFIRMED })
      .sort({ confirmedAt: -1 })
      .limit(30)
      .lean(),
  ]);

  const sellerIds = new Set();
  dueOrders.forEach((o) => sellerIds.add(String(o.seller)));
  openHandovers.forEach((h) => sellerIds.add(String(h.seller)));
  recentDone.forEach((h) => sellerIds.add(String(h.seller)));
  const sellers = await Seller.find({ _id: { $in: [...sellerIds] } })
    .select("shopName name phone address locality city pincode location")
    .lean();
  const sellerById = new Map(sellers.map((s) => [String(s._id), s]));

  const outlets = new Map();
  const outletFor = (sellerId) => {
    const key = String(sellerId);
    if (!outlets.has(key)) {
      outlets.set(key, {
        seller: sellerCard(sellerById.get(key)) || { id: key, name: "Outlet" },
        dueAmount: 0,
        dueOrders: [],
        waitingAmount: 0,
        waiting: [],
        disputedAmount: 0,
        disputed: [],
        handedOverAmount: 0,
        lastHandedOverAt: null,
      });
    }
    return outlets.get(key);
  };

  for (const o of dueOrders) {
    const row = outletFor(o.seller);
    const amount = roundCurrency(o.paymentBreakdown?.codPendingAmount || 0);
    row.dueAmount = roundCurrency(row.dueAmount + amount);
    row.dueOrders.push({ orderId: o.orderId, amount, deliveredAt: o.deliveredAt || null });
  }
  for (const h of openHandovers) {
    const row = outletFor(h.seller);
    const entry = {
      handoverId: String(h._id),
      amount: h.amount,
      orders: h.orders.map((x) => ({ orderId: x.orderId, amount: x.amount })),
      createdAt: h.createdAt,
      disputeReason: h.disputeReason || "",
    };
    if (h.status === COD_HANDOVER_STATUS.DISPUTED) {
      row.disputedAmount = roundCurrency(row.disputedAmount + h.amount);
      row.disputed.push(entry);
    } else {
      row.waitingAmount = roundCurrency(row.waitingAmount + h.amount);
      row.waiting.push(entry);
    }
  }
  for (const h of recentDone) {
    const row = outletFor(h.seller);
    row.handedOverAmount = roundCurrency(row.handedOverAmount + h.amount);
    if (!row.lastHandedOverAt || h.confirmedAt > row.lastHandedOverAt) row.lastHandedOverAt = h.confirmedAt;
  }

  const list = [...outlets.values()].sort(
    (a, b) => b.dueAmount - a.dueAmount || b.waitingAmount - a.waitingAmount,
  );
  const sum = (k) => roundCurrency(list.reduce((s, r) => s + r[k], 0));
  return {
    totals: {
      dueAmount: sum("dueAmount"),
      waitingAmount: sum("waitingAmount"),
      disputedAmount: sum("disputedAmount"),
    },
    outlets: list,
  };
}

/** Rider says: I handed this outlet all the cash I hold for it. */
export async function createHandover({ deliveryBoyId, sellerId }) {
  const riderId = toObjectId(deliveryBoyId, "delivery partner id");
  const sellerObjId = toObjectId(sellerId, "outlet id");

  const due = await Order.find({ deliveryBoy: riderId, seller: sellerObjId, ...RIDER_DUE_FILTER })
    .select("_id")
    .lean();
  if (!due.length) throw svcErr("Nothing is due to this outlet.");

  const handover = await CodHandover.create({
    deliveryBoy: riderId,
    seller: sellerObjId,
    orders: [],
    amount: 0,
  });

  // Claim the orders; one that another request claimed first is skipped.
  await Order.updateMany(
    { _id: { $in: due.map((o) => o._id) }, ...RIDER_DUE_FILTER },
    { $set: { "codSellerSettlement.status": "PENDING_SELLER", "codSellerSettlement.handover": handover._id } },
  );
  const claimed = await Order.find({ "codSellerSettlement.handover": handover._id })
    .select("orderId paymentBreakdown.codPendingAmount")
    .lean();
  if (!claimed.length) {
    await CodHandover.deleteOne({ _id: handover._id });
    throw svcErr("Nothing is due to this outlet.");
  }

  handover.orders = claimed.map((o) => ({
    order: o._id,
    orderId: o.orderId,
    amount: roundCurrency(o.paymentBreakdown?.codPendingAmount || 0),
  }));
  handover.amount = roundCurrency(handover.orders.reduce((s, x) => s + x.amount, 0));
  await handover.save();

  await notify(
    sellerObjId,
    "Seller",
    "COD cash handed over",
    `A delivery partner says they gave you ${money(handover.amount)} COD cash for ${handover.orders.length} order(s). Please confirm in COD Cash.`,
    { handoverId: String(handover._id) },
  );
  await invalidateRiderCaches(riderId);
  return handover.toObject();
}

/* ============================================================
   SELLER CONFIRMS: cash moves rider -> seller
   ============================================================ */

/**
 * Move one order's COD cash from the rider to the seller (one transaction).
 * Idempotent: an order already WITH_SELLER is left alone.
 */
async function moveOrderCashToSeller(orderRef, handover) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const order = await Order.findById(orderRef).session(session);
    if (!order) throw new Error("Order not found");
    if (order.codSellerSettlement?.status === "WITH_SELLER") {
      await session.commitTransaction();
      return { skipped: true, order };
    }
    if (String(order.codSellerSettlement?.handover || "") !== String(handover._id)) {
      throw new Error(`Order ${order.orderId} is not part of this handover`);
    }

    const cash = roundCurrency(order.paymentBreakdown?.codPendingAmount || 0);
    const riderId = order.deliveryBoy || handover.deliveryBoy;

    // 1. Rider no longer holds this cash.
    if (cash > 0) {
      await updateCashInHand({
        ownerType: OWNER_TYPE.DELIVERY_PARTNER,
        ownerId: riderId,
        deltaAmount: -cash,
        session,
        ledgerType: LEDGER_TRANSACTION_TYPE.COD_REMITTED,
        ledgerReference: order.orderId,
        ledgerDescription: "COD cash handed to outlet",
        orderId: order._id,
        paymentMode: "COD",
        metadata: { handoverId: String(handover._id), to: "seller" },
      });
    }

    // 2. Seller's share: it now holds it in cash, so its pending payout for
    //    this order must not be paid as well.
    const payoutShare = roundCurrency(order.paymentBreakdown?.sellerPayoutTotal || 0);
    let sellerShare = 0;
    let sellerPayoutCancelled = false;
    const cancelled = await cancelPendingPayoutForOrder(order._id, PAYOUT_TYPE.SELLER, {
      session,
      remarks: "Seller received its share as COD cash from the delivery partner.",
    });
    if (cancelled) {
      sellerShare = roundCurrency(cancelled.amount);
      sellerPayoutCancelled = true;
    } else {
      const done = await Payout.findOne(
        { relatedOrderIds: order._id, payoutType: PAYOUT_TYPE.SELLER, status: PAYOUT_STATUS.COMPLETED },
        null,
        { session },
      );
      // Already paid out: the seller owes the whole cash back. Not queued
      // yet: the seller keeps its share and no payout will be queued.
      sellerShare = done ? 0 : payoutShare;
    }
    sellerShare = Math.min(sellerShare, cash);
    const adminShare = roundCurrency(Math.max(cash - sellerShare, 0));

    // 3. Admin's share is now held by the seller.
    if (adminShare > 0) {
      await updateCashInHand({
        ownerType: OWNER_TYPE.SELLER,
        ownerId: order.seller,
        deltaAmount: adminShare,
        session,
      });
    }

    order.paymentBreakdown.codRemittedAmount = roundCurrency(
      (order.paymentBreakdown.codRemittedAmount || 0) + cash,
    );
    order.paymentBreakdown.codPendingAmount = 0;
    // Field-wise sets (a spread copy of a nested path drops sub-paths).
    // sellerPayoutQueued also stops a payout being queued for it later.
    order.set("financeFlags.sellerPayoutQueued", true);
    order.set("financeFlags.sellerPayoutHeld", false);
    order.set("settlementStatus.sellerPayout", "COMPLETED");
    order.codSellerSettlement = {
      status: "WITH_SELLER",
      handover: handover._id,
      cashAmount: cash,
      sellerShare,
      adminShare,
      adminSharePaid: 0,
      sellerPayoutCancelled,
      confirmedAt: new Date(),
    };

    await FinanceAuditLog.create(
      [
        {
          action: FINANCE_AUDIT_ACTION.COD_HANDED_TO_SELLER,
          actorType: OWNER_TYPE.SELLER,
          actorId: order.seller,
          orderId: order._id,
          metadata: {
            handoverId: String(handover._id),
            deliveryPartnerId: String(riderId),
            cash,
            sellerShare,
            adminShare,
            sellerPayoutCancelled,
          },
        },
      ],
      { session },
    );

    await order.save({ session });
    await session.commitTransaction();
    return { skipped: false, order, cash, sellerShare, adminShare };
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

/** Apply a handover that has just been claimed as CONFIRMED. */
async function applyConfirmedHandover(handover, previousStatus) {
  try {
    for (const row of handover.orders) {
      await moveOrderCashToSeller(row.order, handover);
    }
  } catch (error) {
    // Put it back so it can be confirmed again; finished orders are skipped.
    await CodHandover.updateOne(
      { _id: handover._id },
      { $set: { status: previousStatus, confirmedAt: null } },
    );
    logger.error("COD handover confirm failed", { handoverId: String(handover._id), error: error.message });
    throw error;
  }

  const seller = await Seller.findById(handover.seller).select("shopName name").lean();
  await Transaction.updateOne(
    { reference: `COD-HND-${handover._id}` },
    {
      $setOnInsert: {
        user: handover.deliveryBoy,
        userModel: "Delivery",
        type: "Cash Settlement",
        amount: -Math.abs(handover.amount),
        status: "Settled",
        reference: `COD-HND-${handover._id}`,
        notes: `Method: Handed to outlet ${seller?.shopName || seller?.name || ""}`.trim(),
        meta: {
          source: "cod_handover_to_seller",
          sellerId: String(handover.seller),
          orders: handover.orders.map((o) => o.orderId),
        },
      },
    },
    { upsert: true },
  );

  await notify(
    handover.deliveryBoy,
    "Delivery",
    "Outlet confirmed your cash",
    `${seller?.shopName || "The outlet"} confirmed receiving ${money(handover.amount)} COD cash.`,
    { handoverId: String(handover._id) },
  );
  await invalidateRiderCaches(handover.deliveryBoy);
  return CodHandover.findById(handover._id).lean();
}

export async function confirmHandover({ sellerId, handoverId }) {
  const sellerObjId = toObjectId(sellerId, "seller id");
  const handover = await CodHandover.findOneAndUpdate(
    { _id: toObjectId(handoverId, "handover id"), seller: sellerObjId, status: COD_HANDOVER_STATUS.PENDING_SELLER },
    { $set: { status: COD_HANDOVER_STATUS.CONFIRMED, confirmedAt: new Date() } },
    { new: true },
  );
  if (!handover) throw svcErr("This handover is not waiting for your confirmation.", 404);
  return applyConfirmedHandover(handover, COD_HANDOVER_STATUS.PENDING_SELLER);
}

export async function disputeHandover({ sellerId, handoverId, reason }) {
  const sellerObjId = toObjectId(sellerId, "seller id");
  const handover = await CodHandover.findOneAndUpdate(
    { _id: toObjectId(handoverId, "handover id"), seller: sellerObjId, status: COD_HANDOVER_STATUS.PENDING_SELLER },
    {
      $set: {
        status: COD_HANDOVER_STATUS.DISPUTED,
        disputedAt: new Date(),
        disputeReason: String(reason || "").slice(0, 300),
      },
    },
    { new: true },
  ).lean();
  if (!handover) throw svcErr("This handover is not waiting for your confirmation.", 404);

  await Order.updateMany(
    { "codSellerSettlement.handover": handover._id, "codSellerSettlement.status": "PENDING_SELLER" },
    { $set: { "codSellerSettlement.status": "DISPUTED" } },
  );
  await notify(
    handover.deliveryBoy,
    "Delivery",
    "Outlet did not confirm your cash",
    `The outlet says it did not receive ${money(handover.amount)}. Admin will look into it.`,
    { handoverId: String(handover._id) },
  );
  await invalidateRiderCaches(handover.deliveryBoy);
  return handover;
}

/* ============================================================
   SELLER VIEW
   ============================================================ */

function adminShareDue(order) {
  const s = order.codSellerSettlement || {};
  return roundCurrency(Math.max((s.adminShare || 0) - (s.adminSharePaid || 0), 0));
}

async function getSellerHeldOrders(sellerObjId, { onlyUnpaid = false, session = null } = {}) {
  const query = Order.find({ seller: sellerObjId, "codSellerSettlement.status": "WITH_SELLER" })
    .select("orderId deliveryBoy codSellerSettlement paymentBreakdown.grandTotal paymentBreakdown.riderPayoutTotal deliveredAt createdAt")
    .sort({ "codSellerSettlement.confirmedAt": 1, createdAt: 1 });
  if (session) query.session(session);
  const orders = await query.lean();
  return onlyUnpaid ? orders.filter((o) => adminShareDue(o) > 0) : orders;
}

function sellerTotals(orders) {
  const t = { cashReceived: 0, sellerShare: 0, adminShare: 0, adminPaid: 0, adminDue: 0, orderCount: orders.length };
  for (const o of orders) {
    const s = o.codSellerSettlement || {};
    t.cashReceived += s.cashAmount || 0;
    t.sellerShare += s.sellerShare || 0;
    t.adminShare += s.adminShare || 0;
    t.adminPaid += s.adminSharePaid || 0;
  }
  for (const k of Object.keys(t)) t[k] = roundCurrency(t[k]);
  t.adminDue = roundCurrency(Math.max(t.adminShare - t.adminPaid, 0));
  return t;
}

function orderRow(o) {
  const s = o.codSellerSettlement || {};
  return {
    orderId: o.orderId,
    orderTotal: roundCurrency(o.paymentBreakdown?.grandTotal || 0),
    riderKept: roundCurrency(o.paymentBreakdown?.riderPayoutTotal || 0),
    cashReceived: roundCurrency(s.cashAmount || 0),
    sellerShare: roundCurrency(s.sellerShare || 0),
    adminShare: roundCurrency(s.adminShare || 0),
    adminPaid: roundCurrency(s.adminSharePaid || 0),
    adminDue: adminShareDue(o),
    receivedAt: s.confirmedAt || null,
  };
}

async function handoverRows(filter, limit = 50) {
  const rows = await CodHandover.find(filter)
    .populate("deliveryBoy", "name phone")
    .populate("seller", "shopName name")
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();
  return rows.map((h) => ({
    handoverId: String(h._id),
    status: h.status,
    amount: h.amount,
    orders: h.orders.map((x) => ({ orderId: x.orderId, amount: x.amount })),
    rider: h.deliveryBoy ? { id: String(h.deliveryBoy._id), name: h.deliveryBoy.name, phone: h.deliveryBoy.phone } : null,
    seller: h.seller ? { id: String(h.seller._id), name: h.seller.shopName || h.seller.name } : null,
    createdAt: h.createdAt,
    confirmedAt: h.confirmedAt,
    disputeReason: h.disputeReason || "",
    resolutionNote: h.resolutionNote || "",
  }));
}

function requestRow(r) {
  return {
    requestId: String(r._id),
    amount: r.amount,
    note: r.note || "",
    status: r.status,
    paidVia: r.paidVia,
    paidAt: r.paidAt,
    createdAt: r.createdAt,
    paidOrders: r.paidOrders || [],
  };
}

/**
 * COD orders of this outlet whose cash the rider gave to the admin (online or
 * by hand). The outlet's share comes from the admin as a normal payout.
 */
async function getCashPaidToAdmin(sellerObjId) {
  const orders = await Order.find({
    seller: sellerObjId,
    paymentMode: "COD",
    "financeFlags.codMarkedCollected": true,
    "paymentBreakdown.codRemittedAmount": { $gt: 0 },
    "codSellerSettlement.status": { $exists: false },
  })
    .select("orderId paymentBreakdown settlementStatus deliveredAt")
    .sort({ deliveredAt: -1 })
    .limit(50)
    .lean();
  const payouts = await Payout.find({
    payoutType: "SELLER",
    relatedOrderIds: { $in: orders.map((o) => o._id) },
  })
    .select("status relatedOrderIds")
    .lean();
  return orders.map((o) => {
    const payout = payouts.find((p) => p.relatedOrderIds.some((id) => String(id) === String(o._id)));
    return {
      orderId: o.orderId,
      deliveredAt: o.deliveredAt,
      paidToAdmin: roundCurrency(o.paymentBreakdown?.codRemittedAmount || 0),
      yourShare: roundCurrency(o.paymentBreakdown?.sellerPayoutTotal || 0),
      payoutStatus: payout?.status || o.settlementStatus?.sellerPayout || "PENDING",
    };
  });
}

export async function getSellerCodSummary(rawSellerId) {
  const sellerObjId = toObjectId(rawSellerId, "seller id");
  const [orders, toConfirm, history, requests, withRiders, paidToAdmin] = await Promise.all([
    getSellerHeldOrders(sellerObjId),
    handoverRows({ seller: sellerObjId, status: { $in: [COD_HANDOVER_STATUS.PENDING_SELLER, COD_HANDOVER_STATUS.DISPUTED] } }),
    handoverRows({ seller: sellerObjId, status: { $in: [COD_HANDOVER_STATUS.CONFIRMED, COD_HANDOVER_STATUS.CANCELLED] } }, 30),
    SellerCodRequest.find({ seller: sellerObjId }).sort({ createdAt: -1 }).limit(30).lean(),
    Order.aggregate([
      { $match: { seller: sellerObjId, ...RIDER_DUE_FILTER } },
      { $group: { _id: null, amount: { $sum: "$paymentBreakdown.codPendingAmount" }, count: { $sum: 1 } } },
    ]),
    getCashPaidToAdmin(sellerObjId),
  ]);

  const openRequest = requests.find((r) => r.status === SELLER_COD_REQUEST_STATUS.REQUESTED);
  return {
    totals: sellerTotals(orders),
    withRiders: {
      amount: roundCurrency(withRiders[0]?.amount || 0),
      orderCount: withRiders[0]?.count || 0,
    },
    toConfirm,
    history,
    paidToAdmin,
    openRequest: openRequest ? requestRow(openRequest) : null,
    requests: requests.map(requestRow),
    orders: orders.slice().reverse().slice(0, 200).map(orderRow),
  };
}

/* ============================================================
   ADMIN SHARE PAYMENT (seller -> admin)
   ============================================================ */

/**
 * Apply a confirmed payment of a request to the seller's orders, oldest
 * first. Only the first caller (client verify / webhook / admin) applies it.
 */
async function applyRequestPayment({ requestFilter, gatewayPaymentId = null, paidVia, actorId = null }) {
  const request = await SellerCodRequest.findOneAndUpdate(
    { ...requestFilter, status: SELLER_COD_REQUEST_STATUS.REQUESTED },
    { $set: { status: SELLER_COD_REQUEST_STATUS.PAYING, gatewayPaymentId, paidVia } },
    { new: true },
  );
  if (!request) {
    const existing = await SellerCodRequest.findOne(requestFilter).lean();
    if (existing) return existing; // already applied by the other path
    throw svcErr("Payment request not found", 404);
  }

  const paidOrders = [];
  let remaining = roundCurrency(request.amount);
  try {
    const orders = await getSellerHeldOrders(request.seller, { onlyUnpaid: true });
    for (const o of orders) {
      if (remaining <= 0) break;
      const part = roundCurrency(Math.min(adminShareDue(o), remaining));
      if (part <= 0) continue;
      await applyAdminSharePaymentToOrder(o._id, part, request, actorId);
      remaining = roundCurrency(remaining - part);
      paidOrders.push({ orderId: o.orderId, amount: part });
    }
    if (remaining > 0) {
      // Paid more than is now due (dues changed after the request). Keep
      // the money with the admin and flag it for a manual look.
      await creditAdminForSellerCod(remaining, request, null);
      logger.error("Seller COD payment larger than dues; extra credited to admin", {
        requestId: String(request._id),
        extra: remaining,
      });
    }
  } catch (error) {
    await SellerCodRequest.updateOne(
      { _id: request._id },
      { $set: { failureReason: error.message, paidOrders } },
    );
    logger.error("Seller COD payment apply failed", { requestId: String(request._id), error: error.message });
    throw error;
  }

  const done = await SellerCodRequest.findByIdAndUpdate(
    request._id,
    {
      $set: {
        status: SELLER_COD_REQUEST_STATUS.PAID,
        paidAt: new Date(),
        paidOrders,
        failureReason: remaining > 0 ? `Paid ${money(remaining)} more than was due` : null,
      },
    },
    { new: true },
  ).lean();

  await Transaction.updateOne(
    { reference: `SCOD-${request._id}` },
    {
      $setOnInsert: {
        user: request.seller,
        userModel: "Seller",
        type: "Cash Settlement",
        amount: -Math.abs(request.amount),
        status: "Settled",
        reference: `SCOD-${request._id}`,
        notes: `Method: COD admin share (${paidVia})`,
        meta: { source: "seller_cod_admin_share", orders: paidOrders.map((p) => p.orderId) },
      },
    },
    { upsert: true },
  ).catch((error) => logger.warn("Seller COD transaction row failed", { error: error.message }));

  return done;
}

async function creditAdminForSellerCod(amount, request, order, session = null) {
  const credit = await creditWallet({
    ownerType: OWNER_TYPE.ADMIN,
    ownerId: null,
    amount,
    bucket: "available",
    session,
  });
  await createLedgerEntry(
    {
      orderId: order?._id || null,
      walletId: credit.wallet._id,
      actorType: OWNER_TYPE.ADMIN,
      actorId: null,
      type: LEDGER_TRANSACTION_TYPE.COD_REMITTED,
      direction: LEDGER_DIRECTION.CREDIT,
      amount,
      paymentMode: "COD",
      metadata: { source: "seller_cod_admin_share", requestId: String(request._id), sellerId: String(request.seller) },
      description: "COD admin share paid by outlet",
      reference: order?.orderId || `SCOD-${request._id}`,
      balanceBefore: credit.before,
      balanceAfter: credit.after,
    },
    { session },
  );
}

async function applyAdminSharePaymentToOrder(orderObjId, amount, request, actorId) {
  const session = await mongoose.startSession();
  try {
    session.startTransaction();
    const order = await Order.findById(orderObjId).session(session);
    const due = adminShareDue(order);
    const part = roundCurrency(Math.min(due, amount));
    if (part <= 0) {
      await session.commitTransaction();
      return 0;
    }
    await updateCashInHand({ ownerType: OWNER_TYPE.SELLER, ownerId: order.seller, deltaAmount: -part, session });
    await creditAdminForSellerCod(part, request, order, session);
    order.codSellerSettlement.adminSharePaid = roundCurrency((order.codSellerSettlement.adminSharePaid || 0) + part);
    await FinanceAuditLog.create(
      [
        {
          action: FINANCE_AUDIT_ACTION.SELLER_COD_ADMIN_SHARE_PAID,
          actorType: OWNER_TYPE.SELLER,
          actorId: actorId || order.seller,
          orderId: order._id,
          metadata: { requestId: String(request._id), amount: part, paidVia: request.paidVia },
        },
      ],
      { session },
    );
    await order.save({ session });
    await session.commitTransaction();
    return part;
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }
}

export async function createSellerCodPaymentOrder({ sellerId, requestId }) {
  const sellerObjId = toObjectId(sellerId, "seller id");
  const request = await SellerCodRequest.findOne({
    _id: toObjectId(requestId, "request id"),
    seller: sellerObjId,
    status: SELLER_COD_REQUEST_STATUS.REQUESTED,
  });
  if (!request) throw svcErr("There is no open payment request.", 404);

  // A payment may already be captured on an earlier checkout whose verify
  // never reached us (network / gateway error). Apply it instead of opening
  // a second checkout, so the seller is never charged twice.
  for (const earlierOrderId of [...(request.gatewayOrderIds || [])].reverse()) {
    const { paidPaise, paymentId } = await fetchCapturedPaise(earlierOrderId);
    if (paidPaise >= Math.round(request.amount * 100)) {
      const applied = await applyRequestPayment({
        requestFilter: { _id: request._id },
        gatewayPaymentId: paymentId,
        paidVia: "razorpay",
      });
      return { requestId: String(request._id), alreadyPaid: true, request: applied };
    }
  }

  const provider = new RazorpayAdapter();
  const { gatewayResponse } = await provider.initiatePayment({
    merchantOrderId: `SCOD-${String(request._id).slice(-8)}-${Date.now()}`,
    amountPaise: Math.round(request.amount * 100),
  });
  request.gatewayOrderId = gatewayResponse.id;
  request.gatewayOrderIds.push(gatewayResponse.id);
  await request.save();

  return {
    requestId: String(request._id),
    key: process.env.RAZORPAY_KEY_ID,
    gatewayOrderId: gatewayResponse.id,
    amountPaise: gatewayResponse.amount,
    currency: gatewayResponse.currency || "INR",
  };
}

/**
 * Paise captured on a Razorpay order (0 when not paid) and the payment id. A gateway error is
 * turned into a 502 with a plain message: never pass Razorpay's own status
 * code (e.g. 429) through to the user.
 */
async function fetchCapturedPaise(gatewayOrderId) {
  let status;
  try {
    status = await new RazorpayAdapter().getPaymentStatus({ merchantOrderId: gatewayOrderId });
  } catch (error) {
    logger.warn("Razorpay status check failed for seller COD payment", {
      gatewayOrderId,
      error: error?.error?.description || error?.message,
      statusCode: error?.statusCode,
    });
    throw svcErr(
      "Could not confirm the payment with Razorpay right now. If money was deducted, tap Pay again in a minute: it will be picked up, not charged twice.",
      502,
    );
  }
  const captured = status?.state === "captured" || status?.state === "paid";
  return {
    paidPaise: captured ? Number(status?.gatewayResponse?.amount_paid || 0) : 0,
    paymentId: captured ? status?.transactionId || null : null,
  };
}

function isValidCheckoutSignature(orderId, paymentId, signature) {
  const secret = String(process.env.RAZORPAY_KEY_SECRET || "").trim();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(String(signature), "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function verifySellerCodPayment({
  sellerId,
  razorpay_order_id: gatewayOrderId,
  razorpay_payment_id: gatewayPaymentId,
  razorpay_signature: signature,
}) {
  const sellerObjId = toObjectId(sellerId, "seller id");
  if (!gatewayOrderId || !gatewayPaymentId || !signature) throw svcErr("Missing payment details");
  const request = await SellerCodRequest.findOne({ seller: sellerObjId, gatewayOrderIds: gatewayOrderId }).lean();
  if (!request) throw svcErr("Payment not found", 404);
  if (!isValidCheckoutSignature(gatewayOrderId, gatewayPaymentId, signature)) {
    throw svcErr("Payment verification failed");
  }
  const { paidPaise } = await fetchCapturedPaise(gatewayOrderId);
  if (paidPaise < Math.round(request.amount * 100)) {
    throw svcErr("Payment is not confirmed yet. If money was deducted it will update automatically.", 409);
  }
  return applyRequestPayment({
    requestFilter: { _id: request._id },
    gatewayPaymentId,
    paidVia: "razorpay",
  });
}

/** Webhook path: returns true when the Razorpay order belongs to a seller COD request. */
export async function handleSellerCodWebhook({ gatewayOrderId, gatewayPaymentId, captured }) {
  const request = await SellerCodRequest.findOne({ gatewayOrderIds: gatewayOrderId }).select("_id").lean();
  if (!request) return false;
  if (captured) {
    await applyRequestPayment({ requestFilter: { _id: request._id }, gatewayPaymentId, paidVia: "razorpay" });
  }
  return true;
}

/* ============================================================
   ADMIN
   ============================================================ */

export async function getAdminSellerCodOverview() {
  const rows = await Order.aggregate([
    {
      $match: {
        paymentMode: "COD",
        seller: { $ne: null },
        status: { $ne: "cancelled" },
        "financeFlags.codMarkedCollected": true,
        $or: [
          { "codSellerSettlement.status": { $exists: true } },
          { "paymentBreakdown.codPendingAmount": { $gt: 0 } },
        ],
      },
    },
    {
      $project: {
        seller: 1,
        st: "$codSellerSettlement.status",
        pending: { $ifNull: ["$paymentBreakdown.codPendingAmount", 0] },
        cash: { $ifNull: ["$codSellerSettlement.cashAmount", 0] },
        sellerShare: { $ifNull: ["$codSellerSettlement.sellerShare", 0] },
        adminShare: { $ifNull: ["$codSellerSettlement.adminShare", 0] },
        adminPaid: { $ifNull: ["$codSellerSettlement.adminSharePaid", 0] },
      },
    },
    {
      $group: {
        _id: "$seller",
        withRiders: { $sum: { $cond: [{ $not: ["$st"] }, "$pending", 0] } },
        awaitingConfirmation: { $sum: { $cond: [{ $eq: ["$st", "PENDING_SELLER"] }, "$pending", 0] } },
        disputed: { $sum: { $cond: [{ $eq: ["$st", "DISPUTED"] }, "$pending", 0] } },
        cashWithSeller: { $sum: { $cond: [{ $eq: ["$st", "WITH_SELLER"] }, "$cash", 0] } },
        sellerShare: { $sum: { $cond: [{ $eq: ["$st", "WITH_SELLER"] }, "$sellerShare", 0] } },
        adminShare: { $sum: { $cond: [{ $eq: ["$st", "WITH_SELLER"] }, "$adminShare", 0] } },
        adminPaid: { $sum: { $cond: [{ $eq: ["$st", "WITH_SELLER"] }, "$adminPaid", 0] } },
        orderCount: { $sum: 1 },
      },
    },
  ]);

  const sellerIds = rows.map((r) => r._id);
  const [sellers, openRequests] = await Promise.all([
    Seller.find({ _id: { $in: sellerIds } }).select("shopName name phone city").lean(),
    SellerCodRequest.find({ seller: { $in: sellerIds }, status: SELLER_COD_REQUEST_STATUS.REQUESTED }).lean(),
  ]);
  const sellerById = new Map(sellers.map((s) => [String(s._id), s]));
  const requestBySeller = new Map(openRequests.map((r) => [String(r.seller), r]));

  const items = rows
    .map((r) => {
      const s = sellerById.get(String(r._id));
      const req = requestBySeller.get(String(r._id));
      const out = {
        sellerId: String(r._id),
        sellerName: s?.shopName || s?.name || "Outlet",
        phone: s?.phone || "",
        city: s?.city || "",
        withRiders: r.withRiders,
        awaitingConfirmation: r.awaitingConfirmation,
        disputed: r.disputed,
        cashWithSeller: r.cashWithSeller,
        sellerShare: r.sellerShare,
        adminShare: r.adminShare,
        adminPaid: r.adminPaid,
        adminDue: Math.max(r.adminShare - r.adminPaid, 0),
        orderCount: r.orderCount,
        openRequest: req ? requestRow(req) : null,
      };
      for (const k of Object.keys(out)) if (typeof out[k] === "number") out[k] = roundCurrency(out[k]);
      return out;
    })
    .sort((a, b) => b.adminDue - a.adminDue || b.withRiders - a.withRiders);

  const sum = (k) => roundCurrency(items.reduce((t, i) => t + i[k], 0));
  return {
    totals: {
      withRiders: sum("withRiders"),
      awaitingConfirmation: sum("awaitingConfirmation"),
      disputed: sum("disputed"),
      cashWithSeller: sum("cashWithSeller"),
      adminShare: sum("adminShare"),
      adminPaid: sum("adminPaid"),
      adminDue: sum("adminDue"),
    },
    items,
  };
}

export async function getAdminSellerCodDetail(rawSellerId) {
  const sellerObjId = toObjectId(rawSellerId, "seller id");
  const seller = await Seller.findById(sellerObjId).select("shopName name phone city address").lean();
  if (!seller) throw svcErr("Seller not found", 404);
  const summary = await getSellerCodSummary(sellerObjId);
  return { seller: sellerCard(seller), ...summary };
}

export async function listCodDisputes() {
  return handoverRows({ status: COD_HANDOVER_STATUS.DISPUTED }, 100);
}

export async function createSellerCodRequest({ adminId, sellerId, amount, note }) {
  const sellerObjId = toObjectId(sellerId, "seller id");
  const open = await SellerCodRequest.findOne({ seller: sellerObjId, status: SELLER_COD_REQUEST_STATUS.REQUESTED }).lean();
  if (open) throw svcErr("This outlet already has an open payment request.");

  const totals = sellerTotals(await getSellerHeldOrders(sellerObjId));
  if (totals.adminDue <= 0) throw svcErr("This outlet has no COD amount due to admin.");
  const requested = amount == null || amount === "" ? totals.adminDue : roundCurrency(amount);
  if (!Number.isFinite(requested) || requested < 1) throw svcErr("Enter a valid amount");
  if (requested > totals.adminDue) throw svcErr(`Only ${money(totals.adminDue)} is due from this outlet.`);

  const request = await SellerCodRequest.create({
    seller: sellerObjId,
    amount: requested,
    note: String(note || "").slice(0, 300),
    requestedBy: adminId ? toObjectId(adminId, "admin id") : null,
  });
  await notify(
    sellerObjId,
    "Seller",
    "COD payment requested",
    `Admin has requested ${money(requested)} — the admin share of the COD cash you hold. Pay it from COD Cash.`,
    { requestId: String(request._id) },
  );
  return requestRow(request.toObject());
}

export async function cancelSellerCodRequest({ requestId }) {
  const request = await SellerCodRequest.findOneAndUpdate(
    { _id: toObjectId(requestId, "request id"), status: SELLER_COD_REQUEST_STATUS.REQUESTED },
    { $set: { status: SELLER_COD_REQUEST_STATUS.CANCELLED, cancelledAt: new Date() } },
    { new: true },
  ).lean();
  if (!request) throw svcErr("Only an open request can be cancelled.", 404);
  return requestRow(request);
}

/** Admin got the money outside the app (bank transfer, cash). */
export async function markSellerCodRequestPaidOffline({ adminId, requestId }) {
  const done = await applyRequestPayment({
    requestFilter: { _id: toObjectId(requestId, "request id") },
    paidVia: "offline",
    actorId: adminId ? toObjectId(adminId, "admin id") : null,
  });
  return requestRow(done);
}

/**
 * Admin settles a dispute: either the outlet did get the cash, or the cash is
 * still with the rider (the orders go back to the rider's due list).
 */
export async function resolveCodDispute({ adminId, handoverId, decision, note }) {
  const id = toObjectId(handoverId, "handover id");
  const resolution = {
    resolvedAt: new Date(),
    resolvedBy: adminId ? toObjectId(adminId, "admin id") : null,
    resolutionNote: String(note || "").slice(0, 300),
  };

  if (decision === "SELLER_RECEIVED") {
    const handover = await CodHandover.findOneAndUpdate(
      { _id: id, status: COD_HANDOVER_STATUS.DISPUTED },
      { $set: { status: COD_HANDOVER_STATUS.CONFIRMED, confirmedAt: new Date(), ...resolution } },
      { new: true },
    );
    if (!handover) throw svcErr("This dispute is already resolved.", 404);
    return applyConfirmedHandover(handover, COD_HANDOVER_STATUS.DISPUTED);
  }

  if (decision === "WITH_RIDER") {
    const handover = await CodHandover.findOneAndUpdate(
      { _id: id, status: COD_HANDOVER_STATUS.DISPUTED },
      { $set: { status: COD_HANDOVER_STATUS.CANCELLED, ...resolution } },
      { new: true },
    ).lean();
    if (!handover) throw svcErr("This dispute is already resolved.", 404);
    await Order.updateMany(
      { "codSellerSettlement.handover": handover._id, "codSellerSettlement.status": { $ne: "WITH_SELLER" } },
      { $unset: { codSellerSettlement: "" } },
    );
    await notify(
      handover.deliveryBoy,
      "Delivery",
      "COD cash still with you",
      `Admin decided the ${money(handover.amount)} is still with you. Please hand it to the outlet again.`,
      { handoverId: String(handover._id) },
    );
    await invalidateRiderCaches(handover.deliveryBoy);
    return handover;
  }

  throw svcErr("decision must be SELLER_RECEIVED or WITH_RIDER");
}
