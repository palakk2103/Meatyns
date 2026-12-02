import Product from "../models/product.js";
import StockHistory from "../models/stockHistory.js";
import { createLowStockAlertCandidate } from "./lowStockAlertService.js";
import { checkPurchasable, tracksStock } from "./productAvailabilityService.js";

const ONLINE_RESERVATION_MS = () =>
  parseInt(process.env.ONLINE_STOCK_RESERVATION_MS || "900000", 10);

export function computeStockReservationWindow(paymentMode) {
  const now = new Date();
  if (String(paymentMode || "").toUpperCase() !== "ONLINE") {
    return {
      status: "COMMITTED",
      reservedAt: now,
      expiresAt: null,
      releasedAt: null,
    };
  }
  return {
    status: "RESERVED",
    reservedAt: now,
    expiresAt: new Date(now.getTime() + ONLINE_RESERVATION_MS()),
    releasedAt: null,
  };
}

export async function reserveStockForItems({
  items,
  sellerId,
  orderId,
  session,
  paymentMode = "COD",
}) {
  const stockType = String(paymentMode || "").toUpperCase() === "ONLINE" ? "Reservation" : "Sale";
  const lowStockAlerts = [];

  for (const item of items) {
    const variantSku = String(item.variantSku || "").trim();

    // One atomic update decides everything: product + variant switches ON,
    // and enough stock unless the product is in "toggle" mode (stock not
    // counted). In toggle mode the number still moves (and moves back on
    // cancel) so every release path stays symmetric.
    const qty = item.quantity;
    const switchOn = { $ne: false };
    let updated;
    if (variantSku) {
      updated = await Product.findOneAndUpdate(
        {
          _id: item.productId,
          isAvailable: switchOn,
          $or: [
            {
              stockMode: "toggle",
              variants: { $elemMatch: { sku: variantSku, isAvailable: switchOn } },
            },
            {
              stockMode: { $ne: "toggle" },
              stock: { $gte: qty },
              variants: { $elemMatch: { sku: variantSku, isAvailable: switchOn, stock: { $gte: qty } } },
            },
          ],
        },
        {
          $inc: {
            stock: -qty,
            "variants.$[v].stock": -qty,
          },
        },
        { new: true, session, arrayFilters: [{ "v.sku": variantSku }] },
      );
    } else {
      updated = await Product.findOneAndUpdate(
        {
          _id: item.productId,
          isAvailable: switchOn,
          $or: [{ stockMode: "toggle" }, { stockMode: { $ne: "toggle" }, stock: { $gte: qty } }],
        },
        {
          $inc: { stock: -qty },
        },
        { new: true, session },
      );
    }

    if (!updated) {
      // Explain why (switched off vs. not enough stock). Best-effort read.
      let reason = "";
      try {
        const current = await Product.findById(item.productId)
          .select("name stock stockMode isAvailable variants")
          .lean();
        const check = checkPurchasable(current, variantSku, qty);
        if (!check.ok && !/stock|Arriving/i.test(check.reason)) reason = check.reason;
      } catch {
        // fall back to the stock message
      }
      const label = `${item.productName}${variantSku ? ` (variant: ${variantSku})` : ""}`;
      const err = new Error(reason ? `${label}: ${reason}` : `Insufficient stock for product: ${label}`);
      err.statusCode = 409;
      throw err;
    }
    const countStock = tracksStock(updated);

    await StockHistory.create(
      [
        {
          product: item.productId,
          seller: sellerId,
          type: stockType,
          quantity: -item.quantity,
          note: `Order #${orderId} ${stockType.toLowerCase()}${variantSku ? ` [variant: ${variantSku}]` : ""}`,
        },
      ],
      { session },
    );

    const previousStock = Number(updated.stock || 0) + Number(item.quantity || 0);
    let previousVariantStock = null;
    let currentVariantStock = null;

    if (variantSku) {
      const matchedVariant = Array.isArray(updated.variants)
        ? updated.variants.find(
          (variant) => String(variant?.sku || "").trim() === variantSku,
        )
        : null;
      if (matchedVariant) {
        currentVariantStock = Number(matchedVariant.stock || 0);
        previousVariantStock = currentVariantStock + Number(item.quantity || 0);
      }
    }

    const alertCandidate = !countStock ? null : createLowStockAlertCandidate({
      product: updated,
      previousStock,
      currentStock: Number(updated.stock || 0),
      variantSku,
      previousVariantStock,
      currentVariantStock,
    });

    if (alertCandidate) {
      lowStockAlerts.push(alertCandidate);
    }
  }

  return lowStockAlerts;
}

export async function releaseStockForOrderItem(order, itemIndex, { session = null, reason = "Item unavailable" } = {}) {
  if (!order || !Array.isArray(order.items) || !order.items[itemIndex]) {
    return false;
  }

  const item = order.items[itemIndex];
  if (item.stockReleased) {
    return false; // Idempotent: already released once
  }

  const variantSku = String(item.variantSku || item.variantSlot || "").trim();

  if (variantSku) {
    await Product.updateOne(
      { _id: item.product, "variants.sku": variantSku },
      {
        $inc: {
          stock: item.quantity,
          "variants.$.stock": item.quantity,
        },
      },
      session ? { session } : {},
    );
  } else {
    await Product.updateOne(
      { _id: item.product },
      { $inc: { stock: item.quantity } },
      session ? { session } : {},
    );
  }

  await StockHistory.create(
    [
      {
        product: item.product,
        seller: order.seller,
        type: "Release",
        quantity: item.quantity,
        note: `Order #${order.orderId} Item #${itemIndex + 1} (${item.name || "Item"}) ${reason}${variantSku ? ` [variant: ${variantSku}]` : ""}`,
        order: order._id,
      },
    ],
    session ? { session } : {},
  );

  item.stockReleased = true;
  return true;
}

export async function releaseReservedStockForOrder(order, { session = null, reason = "Reservation released" } = {}) {
  if (!order || !Array.isArray(order.items) || order.items.length === 0) {
    return false;
  }

  const reservation = order.stockReservation || {};
  if (reservation.status === "RELEASED") {
    return false;
  }

  for (const item of order.items) {
    if (item.stockReleased) {
      continue; // Skip items already released individually during partial fulfillment
    }

    const variantSku = String(item.variantSku || item.variantSlot || "").trim();

    if (variantSku) {
      await Product.updateOne(
        { _id: item.product, "variants.sku": variantSku },
        {
          $inc: {
            stock: item.quantity,
            "variants.$.stock": item.quantity,
          },
        },
        session ? { session } : {},
      );
    } else {
      await Product.updateOne(
        { _id: item.product },
        { $inc: { stock: item.quantity } },
        session ? { session } : {},
      );
    }

    await StockHistory.create(
      [
        {
          product: item.product,
          seller: order.seller,
          type: "Release",
          quantity: item.quantity,
          note: `Order #${order.orderId} ${reason}${variantSku ? ` [variant: ${variantSku}]` : ""}`,
          order: order._id,
        },
      ],
      session ? { session } : {},
    );

    item.stockReleased = true;
  }

  order.stockReservation = {
    ...(order.stockReservation || {}),
    status: "RELEASED",
    releasedAt: new Date(),
  };

  return true;
}
