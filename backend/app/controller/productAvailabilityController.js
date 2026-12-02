import mongoose from "mongoose";
import Product from "../models/product.js";
import Seller from "../models/seller.js";
import { handleResponse } from "../utils/helper.js";
import { buildKey, invalidate } from "../services/cacheService.js";
import { enqueueProductIndex } from "../services/searchSyncService.js";
import logger from "../services/logger.js";
import { sortByDisplayOrder } from "../utils/productDisplayOrder.js";
import {
  STOCK_MODES,
  findVariant,
  syncProductSwitchWithVariants,
} from "../services/productAvailabilityService.js";

/*
 * Product ON/OFF switches (seller + admin) and per-store stock / price (admin).
 *
 * Sellers only ever see names, photos and switches: no stock, no editing.
 */

const isAdmin = (req) => String(req.user?.role || "").toLowerCase() === "admin";

async function invalidateProductCaches(product) {
  try {
    await invalidate(`cache:catalog:product:${product._id}`);
    if (product.slug) await invalidate(`cache:catalog:product:${product.slug}`);
    await invalidate(buildKey("catalog", "productList", "*"));
    await invalidate("cache:offersections:public:*");
    await invalidate("cache:search:*");
  } catch (err) {
    logger.warn?.("[productAvailability] cache invalidation failed", { error: err?.message });
  }
  try {
    await enqueueProductIndex(String(product._id));
  } catch {
    // search indexing is best-effort
  }
}

/** What a seller may see of a product: no stock, no cost figures. */
const toSellerView = (p) => ({
  _id: p._id,
  name: p.name,
  mainImage: p.mainImage || "",
  weight: p.weight || "",
  unit: p.unit,
  unitValue: p.unitValue,
  price: p.price,
  salePrice: p.salePrice,
  status: p.status,
  category: p.categoryId?.name || "",
  isAvailable: p.isAvailable !== false,
  variants: (p.variants || []).map((v) => ({
    _id: v._id,
    name: v.name,
    sku: v.sku,
    price: v.price,
    salePrice: v.salePrice,
    isAvailable: v.isAvailable !== false,
  })),
});

/** Full view for admin: adds stock, stock mode, price override. */
const toAdminView = (p) => ({
  ...toSellerView(p),
  sellerId: p.sellerId,
  stock: Number(p.stock) || 0,
  stockMode: p.stockMode === "toggle" ? "toggle" : "quantity",
  priceOverride: p.priceOverride === true,
  approvalStatus: p.approvalStatus,
  variants: (p.variants || []).map((v) => ({
    _id: v._id,
    name: v.name,
    sku: v.sku,
    price: v.price,
    salePrice: v.salePrice,
    stock: Number(v.stock) || 0,
    isAvailable: v.isAvailable !== false,
  })),
});

const LIST_FIELDS =
  "name slug mainImage weight unit unitValue price salePrice stock stockMode isAvailable priceOverride status approvalStatus sellerId categoryId variants";

/* GET /products/seller/availability  (seller) */
export const getSellerAvailabilityList = async (req, res) => {
  try {
    const products = await Product.find({ sellerId: req.user.id })
      .select(LIST_FIELDS)
      .populate("categoryId", "name")
      .lean();
    return handleResponse(res, 200, "Products fetched", sortByDisplayOrder(products).map(toSellerView));
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* GET /products/admin/seller/:sellerId  (admin) */
export const getAdminSellerProducts = async (req, res) => {
  try {
    const { sellerId } = req.params;
    if (!mongoose.isValidObjectId(sellerId)) return handleResponse(res, 400, "Invalid seller id");
    const [seller, products] = await Promise.all([
      Seller.findById(sellerId).select("_id shopName name city locality").lean(),
      Product.find({ sellerId }).select(LIST_FIELDS).populate("categoryId", "name").lean(),
    ]);
    if (!seller) return handleResponse(res, 404, "Seller not found");
    return handleResponse(res, 200, "Seller products fetched", {
      seller,
      items: sortByDisplayOrder(products).map(toAdminView),
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/**
 * PATCH /products/:id/availability  (seller: own products, admin: any)
 * body: { isAvailable: boolean }                       -> product switch
 *    or { variantSku | variantId, isAvailable: boolean } -> one variant's switch
 */
export const setProductAvailability = async (req, res) => {
  try {
    const { id } = req.params;
    const { variantSku, variantId } = req.body || {};
    if (typeof req.body?.isAvailable !== "boolean") {
      return handleResponse(res, 400, "isAvailable must be true or false");
    }
    const turnOn = req.body.isAvailable;
    if (!mongoose.isValidObjectId(id)) return handleResponse(res, 400, "Invalid product id");

    const query = isAdmin(req) ? { _id: id } : { _id: id, sellerId: req.user.id };
    const product = await Product.findOne(query);
    if (!product) return handleResponse(res, 404, "Product not found");

    const variants = product.variants || [];
    if (variantSku || variantId) {
      const variant = variantId
        ? variants.find((v) => String(v._id) === String(variantId))
        : findVariant(product, variantSku);
      if (!variant) return handleResponse(res, 404, "Variant not found");
      variant.isAvailable = turnOn;
      syncProductSwitchWithVariants(product, { variantTurnedOn: turnOn });
    } else {
      // Turning a product ON whose variants are all OFF would still sell
      // nothing, so switch them all back ON with it.
      if (turnOn && variants.length && !variants.some((v) => v.isAvailable !== false)) {
        variants.forEach((v) => { v.isAvailable = true; });
      }
      product.isAvailable = turnOn;
    }

    await product.save();
    await invalidateProductCaches(product);
    // Lists show the category name; send it back so the row keeps it after saving.
    await product.populate("categoryId", "name");
    const view = isAdmin(req) ? toAdminView(product.toObject()) : toSellerView(product.toObject());
    return handleResponse(res, 200, "Availability updated", view);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

const toNonNegative = (value, label) => {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    const err = new Error(`${label} must be a number 0 or more`);
    err.statusCode = 400;
    throw err;
  }
  return n;
};

/**
 * PATCH /products/:id/inventory  (admin only) — one store's copy.
 * body: {
 *   stockMode?: "quantity" | "toggle",
 *   stock?: number,                      // product without variants
 *   price?, salePrice?,                  // store-specific price
 *   priceOverride?: boolean,             // false = follow the city price again
 *   variants?: [{ _id | sku, stock?, price?, salePrice? }]
 * }
 * Giving a price marks the product priceOverride=true unless told otherwise.
 */
export const setProductInventory = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return handleResponse(res, 400, "Invalid product id");
    const product = await Product.findById(id);
    if (!product) return handleResponse(res, 404, "Product not found");

    const body = req.body || {};
    let priceChanged = false;

    if (body.stockMode !== undefined) {
      if (!STOCK_MODES.includes(body.stockMode)) {
        return handleResponse(res, 400, `stockMode must be one of: ${STOCK_MODES.join(", ")}`);
      }
      product.stockMode = body.stockMode;
    }

    const price = toNonNegative(body.price, "Price");
    const salePrice = toNonNegative(body.salePrice, "Sale price");
    if (price !== undefined) { product.price = price; priceChanged = true; }
    if (salePrice !== undefined) { product.salePrice = salePrice; priceChanged = true; }

    const variants = product.variants || [];
    if (Array.isArray(body.variants)) {
      for (const input of body.variants) {
        const variant = input?._id
          ? variants.find((v) => String(v._id) === String(input._id))
          : findVariant(product, input?.sku);
        if (!variant) return handleResponse(res, 404, `Variant not found: ${input?.sku || input?._id}`);
        const vStock = toNonNegative(input.stock, `${variant.name} stock`);
        const vPrice = toNonNegative(input.price, `${variant.name} price`);
        const vSale = toNonNegative(input.salePrice, `${variant.name} sale price`);
        if (vStock !== undefined) variant.stock = vStock;
        if (vPrice !== undefined) { variant.price = vPrice; priceChanged = true; }
        if (vSale !== undefined) { variant.salePrice = vSale; priceChanged = true; }
      }
    }

    // With variants the product stock is the sum of its variants (that is how
    // orders move it: both numbers drop together).
    if (variants.length) {
      if (Array.isArray(body.variants) && body.variants.some((v) => v?.stock !== undefined)) {
        product.stock = variants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
      }
    } else {
      const stock = toNonNegative(body.stock, "Stock");
      if (stock !== undefined) product.stock = stock;
    }

    if (typeof body.priceOverride === "boolean") product.priceOverride = body.priceOverride;
    else if (priceChanged) product.priceOverride = true;

    await product.save();
    await invalidateProductCaches(product);
    await product.populate("categoryId", "name");
    return handleResponse(res, 200, "Stock and price updated", toAdminView(product.toObject()));
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};
