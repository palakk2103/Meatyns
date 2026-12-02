import mongoose from "mongoose";
import Order from "../models/order.js";
import Seller from "../models/seller.js";
import handleResponse from "../utils/helper.js";

/*
 * App (online) sales report: which item and variant sold how much, per day
 * or date range, per store or all stores together. Offline counter sales are
 * not in here (those live in the Daily Carcass Log).
 *
 * A sale = an order placed through the app that is not cancelled, not an
 * unpaid / failed / refunded online payment, and the line itself was not
 * marked unavailable, cancelled or returned.
 */

const IST_OFFSET = "+05:30";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const IST_SHIFT_MS = 5.5 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 93;

const istToday = () => new Date(Date.now() + IST_SHIFT_MS).toISOString().slice(0, 10);
const dayStart = (s) => new Date(`${s}T00:00:00${IST_OFFSET}`);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

const isValidDate = (s) => {
  if (!DATE_RE.test(String(s || ""))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** ?date=YYYY-MM-DD (one day) or ?from&to. Defaults to today (IST). */
function resolveRange(query = {}) {
  const today = istToday();
  let from = query.from || query.date || today;
  let to = query.to || query.date || from;
  if (!isValidDate(from) || !isValidDate(to)) return { error: "Dates must be YYYY-MM-DD" };
  if (from > to) [from, to] = [to, from];
  const days = Math.round((dayStart(to) - dayStart(from)) / DAY_MS) + 1;
  if (days > MAX_RANGE_DAYS) return { error: `Date range cannot exceed ${MAX_RANGE_DAYS} days` };
  return { from, to };
}

const unitLabel = (unit, unitValue) => {
  const u = String(unit || "").toLowerCase();
  const v = Number(unitValue) || 1;
  if (!u) return "";
  return v === 1 ? u : `${v} ${u}`;
};

async function buildSalesReport({ from, to, sellerId = null }) {
  const match = {
    createdAt: { $gte: dayStart(from), $lt: new Date(dayStart(to).getTime() + DAY_MS) },
    status: { $ne: "cancelled" },
    seller: { $ne: null },
    paymentStatus: { $nin: ["FAILED", "REFUNDED"] },
    // An online-payment order that was never paid is not a sale.
    $nor: [{ paymentMode: "ONLINE", paymentStatus: "CREATED" }],
  };
  if (sellerId) match.seller = new mongoose.Types.ObjectId(String(sellerId));

  const lines = await Order.aggregate([
    { $match: match },
    { $unwind: "$items" },
    { $match: { "items.status": { $nin: ["UNAVAILABLE", "CANCELLED", "RETURNED"] } } },
    {
      $project: {
        orderId: "$_id",
        seller: 1,
        date: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } },
        name: "$items.name",
        variantName: "$items.variantName",
        unit: "$items.unit",
        unitValue: "$items.unitValue",
        image: "$items.image",
        quantity: "$items.quantity",
        amount: { $multiply: [{ $ifNull: ["$items.price", 0] }, { $ifNull: ["$items.quantity", 0] }] },
      },
    },
  ]);

  const items = new Map();
  const sellers = new Map();
  const days = new Map();
  const orderIds = new Set();

  for (const l of lines) {
    const name = String(l.name || "Item").trim();
    const variantName = String(l.variantName || "").trim();
    const key = `${name.toLowerCase()}|${variantName.toLowerCase()}|${l.unit || ""}|${l.unitValue || ""}`;
    const item = items.get(key) || {
      name,
      variantName,
      unit: unitLabel(l.unit, l.unitValue),
      image: l.image || "",
      quantity: 0,
      amount: 0,
      orders: new Set(),
    };
    item.quantity += Number(l.quantity) || 0;
    item.amount += Number(l.amount) || 0;
    item.orders.add(String(l.orderId));
    items.set(key, item);

    const sKey = String(l.seller);
    const s = sellers.get(sKey) || { sellerId: sKey, quantity: 0, amount: 0, orders: new Set() };
    s.quantity += Number(l.quantity) || 0;
    s.amount += Number(l.amount) || 0;
    s.orders.add(String(l.orderId));
    sellers.set(sKey, s);

    const d = days.get(l.date) || { date: l.date, quantity: 0, amount: 0, orders: new Set() };
    d.quantity += Number(l.quantity) || 0;
    d.amount += Number(l.amount) || 0;
    d.orders.add(String(l.orderId));
    days.set(l.date, d);

    orderIds.add(String(l.orderId));
  }

  const sellerDocs = sellers.size
    ? await Seller.find({ _id: { $in: [...sellers.keys()] } }).select("_id shopName name city").lean()
    : [];
  const sellerInfo = new Map(sellerDocs.map((s) => [String(s._id), s]));

  const finish = (row) => ({
    ...row,
    quantity: round3(row.quantity),
    amount: round2(row.amount),
    orders: row.orders.size,
  });

  return {
    from,
    to,
    totals: {
      orders: orderIds.size,
      quantity: round3(lines.reduce((sum, l) => sum + (Number(l.quantity) || 0), 0)),
      amount: round2(lines.reduce((sum, l) => sum + (Number(l.amount) || 0), 0)),
      itemTypes: items.size,
    },
    items: [...items.values()].map(finish).sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name)),
    bySeller: [...sellers.values()]
      .map((s) => ({
        ...finish(s),
        shopName: sellerInfo.get(s.sellerId)?.shopName || sellerInfo.get(s.sellerId)?.name || "Store",
        city: sellerInfo.get(s.sellerId)?.city || "",
      }))
      .sort((a, b) => b.amount - a.amount),
    days: [...days.values()].map(finish).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/* GET /api/seller/sales-report?date= | ?from&to   (own store only) */
export const getSellerSalesReport = async (req, res) => {
  try {
    const range = resolveRange(req.query);
    if (range.error) return handleResponse(res, 400, range.error);
    const report = await buildSalesReport({ ...range, sellerId: req.user.id });
    delete report.bySeller;
    return handleResponse(res, 200, "Sales report fetched", report);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* GET /api/admin/sales-report?date= | ?from&to [&sellerId]  (all stores or one) */
export const getAdminSalesReport = async (req, res) => {
  try {
    const range = resolveRange(req.query);
    if (range.error) return handleResponse(res, 400, range.error);
    const sellerId = req.query.sellerId && req.query.sellerId !== "all" ? req.query.sellerId : null;
    if (sellerId && !mongoose.isValidObjectId(sellerId)) return handleResponse(res, 400, "Invalid seller id");
    const report = await buildSalesReport({ ...range, sellerId });
    return handleResponse(res, 200, "Sales report fetched", report);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* GET /api/admin/sales-report/sellers — store list for the picker */
export const listSalesReportSellers = async (req, res) => {
  try {
    const sellers = await Seller.find({ applicationStatus: "approved" })
      .select("_id shopName name city")
      .sort({ shopName: 1 })
      .lean();
    return handleResponse(res, 200, "Sellers fetched", sellers);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
