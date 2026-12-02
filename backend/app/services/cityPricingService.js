import Product from "../models/product.js";
import Seller from "../models/seller.js";
import CityPrice from "../models/cityPrice.js";
import { buildKey, invalidate } from "./cacheService.js";
import { enqueueProductIndex } from "./searchSyncService.js";
import logger from "./logger.js";

/**
 * City-wise prices: admin sets a product's price once per city and every
 * store in that city gets it. A store given its own price
 * (product.priceOverride = true) keeps it until admin resets it.
 *
 * Products are matched by name (lower-cased), the same way catalogSyncService
 * matches store copies; cities by the seller's `city` field (lower-cased).
 */

export const catalogKeyOf = (name) => String(name || "").trim().toLowerCase();
export const cityKeyOf = (city) => String(city || "").trim().toLowerCase();
const NO_CITY = "";

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const effectiveVariantPrice = (cityPrice, variantName) =>
  (cityPrice?.variants || []).find((v) => catalogKeyOf(v.name) === catalogKeyOf(variantName)) || null;

/**
 * Write a city price onto one product (plain object or document). Variants are
 * matched by name; variants the city price does not list keep their price.
 */
export function applyCityPriceToProduct(product, cityPrice) {
  if (!product || !cityPrice) return product;
  product.price = cityPrice.price;
  product.salePrice = cityPrice.salePrice || 0;
  for (const variant of product.variants || []) {
    const vp = effectiveVariantPrice(cityPrice, variant.name);
    if (vp) {
      variant.price = vp.price;
      variant.salePrice = vp.salePrice || 0;
    }
  }
  return product;
}

/** City price for a new store copy (used by catalogSyncService). */
export async function findCityPrice(productName, sellerCity) {
  const city = cityKeyOf(sellerCity);
  if (!city) return null;
  return CityPrice.findOne({ catalogKey: catalogKeyOf(productName), city }).lean();
}

async function loadApprovedSellers() {
  return Seller.find({ applicationStatus: "approved" }).select("_id shopName city").lean();
}

/**
 * Everything the admin pricing page needs: cities (with store counts) and, per
 * product, the current price in each city.
 */
export async function getCityPricingOverview() {
  const sellers = await loadApprovedSellers();
  const cityOfSeller = new Map();
  const cities = new Map(); // key -> { city, label, sellerCount }
  for (const s of sellers) {
    const key = cityKeyOf(s.city);
    cityOfSeller.set(String(s._id), key);
    const entry = cities.get(key) || { city: key, label: key ? String(s.city).trim() : "No city set", sellerCount: 0 };
    entry.sellerCount += 1;
    cities.set(key, entry);
  }

  const [products, saved] = await Promise.all([
    Product.find({ sellerId: { $in: sellers.map((s) => s._id) } })
      .select("name mainImage price salePrice variants.name variants.price variants.salePrice sellerId priceOverride")
      .lean(),
    CityPrice.find({}).lean(),
  ]);
  const savedMap = new Map(saved.map((cp) => [`${cp.catalogKey}|${cp.city}`, cp]));

  const byProduct = new Map();
  for (const p of products) {
    const key = catalogKeyOf(p.name);
    if (!key) continue;
    const entry = byProduct.get(key) || { key, name: String(p.name).trim(), image: p.mainImage || "", variantNames: [], cities: {} };
    if (!entry.image && p.mainImage) entry.image = p.mainImage;
    for (const v of p.variants || []) {
      if (v?.name && !entry.variantNames.some((n) => catalogKeyOf(n) === catalogKeyOf(v.name))) {
        entry.variantNames.push(v.name);
      }
    }

    const city = cityOfSeller.get(String(p.sellerId)) ?? NO_CITY;
    const cell = entry.cities[city] || { stores: 0, overrides: 0, prices: new Set(), sample: null };
    cell.stores += 1;
    if (p.priceOverride) cell.overrides += 1;
    else {
      cell.prices.add(JSON.stringify([p.price, p.salePrice, (p.variants || []).map((v) => [v.name, v.price, v.salePrice])]));
      cell.sample = cell.sample || p;
    }
    entry.cities[city] = cell;
    byProduct.set(key, entry);
  }

  const items = [...byProduct.values()].map((entry) => {
    const outCities = {};
    for (const [city, cell] of Object.entries(entry.cities)) {
      const savedPrice = savedMap.get(`${entry.key}|${city}`) || null;
      const sample = cell.sample;
      outCities[city] = {
        stores: cell.stores,
        overrides: cell.overrides,
        // Stores following the city price disagree (e.g. set before city
        // pricing existed). Saving a city price makes them equal again.
        mixed: cell.prices.size > 1,
        saved: Boolean(savedPrice),
        price: savedPrice ? savedPrice.price : sample?.price ?? null,
        salePrice: savedPrice ? savedPrice.salePrice : sample?.salePrice ?? null,
        variants: entry.variantNames.map((name) => {
          const fromSaved = savedPrice ? effectiveVariantPrice(savedPrice, name) : null;
          const fromSample = (sample?.variants || []).find((v) => catalogKeyOf(v.name) === catalogKeyOf(name));
          const src = fromSaved || fromSample || null;
          return { name, price: src?.price ?? null, salePrice: src?.salePrice ?? null };
        }),
      };
    }
    return { key: entry.key, name: entry.name, image: entry.image, variantNames: entry.variantNames, cities: outCities };
  });
  items.sort((a, b) => a.name.localeCompare(b.name));

  return {
    cities: [...cities.values()].sort((a, b) => (a.city === NO_CITY) - (b.city === NO_CITY) || a.label.localeCompare(b.label)),
    products: items,
  };
}

const validPrice = (value, label) => {
  const n = Number(value);
  if (value === "" || value === null || value === undefined || !Number.isFinite(n) || n < 0) {
    const err = new Error(`${label} must be a number 0 or more`);
    err.statusCode = 400;
    throw err;
  }
  return round2(n);
};

/**
 * Save a city price and apply it to every store in that city.
 * @returns {{ cityPrice, updated, skippedOverrides }}
 */
export async function setCityPrice({ productName, city, price, salePrice = 0, variants = [], adminId = null }) {
  const catalogKey = catalogKeyOf(productName);
  const cityKey = cityKeyOf(city);
  if (!catalogKey) throw Object.assign(new Error("Product name is required"), { statusCode: 400 });
  if (!cityKey) throw Object.assign(new Error("City is required"), { statusCode: 400 });

  const doc = {
    catalogKey,
    productName: String(productName).trim(),
    city: cityKey,
    cityLabel: String(city).trim(),
    price: validPrice(price, "Price"),
    salePrice: salePrice === "" || salePrice === null || salePrice === undefined ? 0 : validPrice(salePrice, "Sale price"),
    variants: (Array.isArray(variants) ? variants : [])
      .filter((v) => v && String(v.name || "").trim() && v.price !== "" && v.price !== null && v.price !== undefined)
      .map((v) => ({
        name: String(v.name).trim(),
        price: validPrice(v.price, `${v.name} price`),
        salePrice: v.salePrice === "" || v.salePrice == null ? 0 : validPrice(v.salePrice, `${v.name} sale price`),
      })),
    updatedBy: adminId,
  };
  if (doc.salePrice > doc.price) {
    throw Object.assign(new Error("Sale price cannot be more than the price"), { statusCode: 400 });
  }

  const cityPrice = await CityPrice.findOneAndUpdate(
    { catalogKey, city: cityKey },
    { $set: doc },
    { upsert: true, new: true, runValidators: true },
  ).lean();

  const sellers = (await loadApprovedSellers()).filter((s) => cityKeyOf(s.city) === cityKey);
  const products = await Product.find({ sellerId: { $in: sellers.map((s) => s._id) } });
  let updated = 0;
  let skippedOverrides = 0;
  for (const product of products) {
    if (catalogKeyOf(product.name) !== catalogKey) continue;
    if (product.priceOverride) {
      skippedOverrides += 1;
      continue;
    }
    applyCityPriceToProduct(product, cityPrice);
    // eslint-disable-next-line no-await-in-loop
    await product.save();
    updated += 1;
    // eslint-disable-next-line no-await-in-loop
    await enqueueProductIndex(String(product._id)).catch(() => {});
    // eslint-disable-next-line no-await-in-loop
    await invalidate(`cache:catalog:product:${product._id}`).catch(() => {});
    if (product.slug) {
      // eslint-disable-next-line no-await-in-loop
      await invalidate(`cache:catalog:product:${product.slug}`).catch(() => {});
    }
  }

  try {
    await invalidate(buildKey("catalog", "productList", "*"));
    await invalidate("cache:offersections:public:*");
    await invalidate("cache:search:*");
  } catch (err) {
    logger.warn?.("[cityPricing] cache invalidation failed", { error: err?.message });
  }

  return { cityPrice, updated, skippedOverrides };
}

/**
 * Put one store's product back on its city price (clears priceOverride).
 * Returns the saved product, or null when the city has no saved price.
 */
export async function resetProductToCityPrice(productId) {
  const product = await Product.findById(productId);
  if (!product) throw Object.assign(new Error("Product not found"), { statusCode: 404 });
  const seller = await Seller.findById(product.sellerId).select("city").lean();
  const cityPrice = await findCityPrice(product.name, seller?.city);
  product.priceOverride = false;
  if (cityPrice) applyCityPriceToProduct(product, cityPrice);
  await product.save();
  await invalidate(`cache:catalog:product:${product._id}`).catch(() => {});
  await invalidate(buildKey("catalog", "productList", "*")).catch(() => {});
  return { product, cityPriceFound: Boolean(cityPrice) };
}
