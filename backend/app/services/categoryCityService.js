import mongoose from "mongoose";
import Category from "../models/category.js";
import Seller from "../models/seller.js";

/**
 * City-limited categories.
 *
 * A category can be limited to some cities (category.cities, lower-cased).
 * Empty list = sold in every city (the default for all existing categories).
 * A limit also covers everything below the category: if "Grocery" is limited
 * to Kolhapur, its sub-categories are Kolhapur-only too.
 *
 * Products are stored per store, so a product is hidden when its category is
 * not allowed in ITS STORE's city. Customers are always served by one store,
 * so this is the same as "hidden in the customer's city".
 */

export const normalizeCity = (value) => String(value ?? "").trim().toLowerCase();

/** Accepts an array, a JSON array string or "a,b" and returns unique lower-cased cities. */
export function parseCityList(input) {
  if (input === undefined || input === null) return [];
  let list = input;
  if (typeof list === "string") {
    const raw = list.trim();
    if (!raw) return [];
    if (raw.startsWith("[")) {
      try {
        list = JSON.parse(raw);
      } catch {
        list = raw.replace(/^\[|\]$/g, "").split(",");
      }
    } else {
      list = raw.split(",");
    }
  }
  if (!Array.isArray(list)) list = [list];
  return [...new Set(list.map((c) => normalizeCity(String(c ?? "").replace(/^"|"$/g, ""))).filter(Boolean))];
}

// Short in-process cache: categories change rarely and this is read on every
// customer catalogue request. Cleared on every category write in this process.
const SNAPSHOT_TTL_MS = 30 * 1000;
let snapshot = null;

async function loadSnapshot() {
  if (snapshot && Date.now() - snapshot.loadedAt < SNAPSHOT_TTL_MS) return snapshot;
  const categories = await Category.find({}).select("_id parentId cities").lean();
  const byId = new Map();
  let hasLimits = false;
  for (const c of categories) {
    const cities = parseCityList(c.cities);
    if (cities.length) hasLimits = true;
    byId.set(String(c._id), { parentId: c.parentId ? String(c.parentId) : null, cities });
  }
  snapshot = { loadedAt: Date.now(), byId, hasLimits, hiddenByCity: new Map() };
  return snapshot;
}

export function clearCategoryCityCache() {
  snapshot = null;
  sellerCityCache.clear();
}

/** Set of category ids (strings) that must not be shown in `city`. */
export async function getHiddenCategoryIds(city) {
  const snap = await loadSnapshot();
  if (!snap.hasLimits) return new Set();
  const key = normalizeCity(city);
  if (snap.hiddenByCity.has(key)) return snap.hiddenByCity.get(key);

  const hidden = new Set();
  for (const [id] of snap.byId) {
    let cursor = id;
    const seen = new Set();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const node = snap.byId.get(cursor);
      if (!node) break;
      if (node.cities.length && !node.cities.includes(key)) {
        hidden.add(id);
        break;
      }
      cursor = node.parentId;
    }
  }
  snap.hiddenByCity.set(key, hidden);
  return hidden;
}

const productCategoryIds = (product) =>
  [product?.headerId, product?.categoryId, product?.subcategoryId]
    .map((v) => (v && typeof v === "object" && v._id ? v._id : v))
    .filter(Boolean)
    .map(String);

/** True when any of the product's categories is hidden in `city`. */
export async function isProductHiddenInCity(product, city) {
  const hidden = await getHiddenCategoryIds(city);
  if (!hidden.size) return false;
  return productCategoryIds(product).some((id) => hidden.has(id));
}

// Store city rarely changes; a short cache saves a DB round trip per request.
const SELLER_CITY_TTL_MS = 30 * 1000;
const sellerCityCache = new Map(); // sellerId -> { city, at }

async function sellerCityMap(sellerIds = []) {
  const ids = [...new Set(sellerIds.map(String))].filter((id) => mongoose.Types.ObjectId.isValid(id));
  const result = new Map();
  const missing = [];
  for (const id of ids) {
    const hit = sellerCityCache.get(id);
    if (hit && Date.now() - hit.at < SELLER_CITY_TTL_MS) result.set(id, hit.city);
    else missing.push(id);
  }
  if (missing.length) {
    const sellers = await Seller.find({ _id: { $in: missing } }).select("_id city").lean();
    for (const s of sellers) {
      const city = normalizeCity(s.city);
      sellerCityCache.set(String(s._id), { city, at: Date.now() });
      result.set(String(s._id), city);
    }
  }
  return result;
}

/** True when at least one category is limited to some cities. */
export async function hasCityLimits() {
  return (await loadSnapshot()).hasLimits;
}

export async function getSellerCity(sellerId) {
  const map = await sellerCityMap([sellerId]);
  return map.get(String(sellerId)) || "";
}

/** Is this product (a store copy) hidden in its own store's city? */
export async function isProductHiddenForItsStore(product) {
  const snap = await loadSnapshot();
  if (!snap.hasLimits) return false;
  const sellerId = product?.sellerId?._id || product?.sellerId;
  if (!sellerId) return false;
  return isProductHiddenInCity(product, await getSellerCity(sellerId));
}

/**
 * Mongo filter that drops products whose category is not allowed in their
 * store's city, for products of the given stores. null = nothing to filter.
 */
export async function buildCityCategoryFilter(sellerIds = []) {
  if (!sellerIds.length) return null;
  const snap = await loadSnapshot();
  if (!snap.hasLimits) return null;
  const cities = await sellerCityMap(sellerIds);
  const clauses = [];
  let anyHidden = false;
  for (const sellerId of sellerIds) {
    const hidden = await getHiddenCategoryIds(cities.get(String(sellerId)) || "");
    const sellerObjectId = new mongoose.Types.ObjectId(String(sellerId));
    if (!hidden.size) {
      clauses.push({ sellerId: sellerObjectId });
      continue;
    }
    anyHidden = true;
    const nin = [...hidden].map((id) => new mongoose.Types.ObjectId(id));
    clauses.push({
      sellerId: sellerObjectId,
      headerId: { $nin: nin },
      categoryId: { $nin: nin },
      subcategoryId: { $nin: nin },
    });
  }
  return anyHidden ? { $or: clauses } : null;
}

/** Drop hidden categories (and their children) from a category tree. */
export function filterCategoryTree(tree, hidden) {
  if (!Array.isArray(tree) || !hidden?.size) return tree;
  return tree
    .filter((node) => node && !hidden.has(String(node._id)))
    .map((node) =>
      Array.isArray(node.children) ? { ...node, children: filterCategoryTree(node.children, hidden) } : node,
    );
}

export function filterCategoryList(list, hidden) {
  if (!Array.isArray(list) || !hidden?.size) return list;
  return list.filter((c) => c && !hidden.has(String(c._id)));
}

/** Distinct cities of approved stores, for the admin picker. */
/** City name for screens and messages: "surat" -> "Surat". Names that already have capitals are kept. */
export function cityDisplayName(name) {
  const text = String(name || "").trim();
  if (text !== text.toLowerCase()) return text;
  return text.replace(/(^|[\s-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
}

export async function listStoreCities() {
  const sellers = await Seller.find({ applicationStatus: "approved" }).select("city").lean();
  const byKey = new Map();
  for (const s of sellers) {
    const key = normalizeCity(s.city);
    if (!key) continue;
    const entry = byKey.get(key) || { city: key, label: String(s.city).trim(), storeCount: 0 };
    entry.storeCount += 1;
    byKey.set(key, entry);
  }
  return [...byKey.values()].sort((a, b) => a.label.localeCompare(b.label));
}
