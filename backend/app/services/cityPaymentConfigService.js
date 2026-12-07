import CityDeliveryConfig, { CITY_DELIVERY_MODES } from "../models/cityDeliveryConfig.js";
import CityPaymentConfig from "../models/cityPaymentConfig.js";
import Seller from "../models/seller.js";
import Setting from "../models/setting.js";
import { cityDisplayName, listStoreCities, normalizeCity } from "./categoryCityService.js";

/**
 * City-wise cash-on-delivery rules: COD on/off and a maximum cart weight (kg)
 * for COD orders. Cities come from approved stores, same as the delivery
 * method page. A city never configured allows COD with no limit.
 *
 * A city on third-party delivery is always online-only, whatever its COD rules
 * say. The saved rules apply again once the city is back on own delivery.
 */

export const COD_BLOCK_CODES = Object.freeze({
  GLOBAL: "COD_DISABLED",
  DISABLED: "COD_DISABLED_FOR_CITY",
  WEIGHT: "COD_WEIGHT_LIMIT",
  THIRD_PARTY: "COD_UNAVAILABLE_THIRD_PARTY",
});

const MAX_KG_CEILING = 1000;

function httpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  return err;
}

const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;

function shape(cityKey, label, row, storeCount) {
  return {
    city: cityKey,
    label: cityDisplayName(row?.cityLabel || label || cityKey),
    storeCount,
    codEnabled: row?.codEnabled !== false,
    codMaxKg: Number(row?.codMaxKg) > 0 ? Number(row.codMaxKg) : null,
    configured: Boolean(row),
    updatedAt: row?.updatedAt || null,
    updatedBy: row?.updatedByRole
      ? { role: row.updatedByRole, name: row.updatedByName || null }
      : null,
    history: (row?.history || []).slice(-10).reverse(),
  };
}

export async function listCityPaymentConfigs() {
  const [cities, rows, thirdPartyRows] = await Promise.all([
    listStoreCities(),
    CityPaymentConfig.find({}).lean(),
    CityDeliveryConfig.find({ mode: CITY_DELIVERY_MODES.THIRD_PARTY }).lean(),
  ]);
  const thirdPartyCities = new Set(thirdPartyRows.map((r) => r.city));
  const byCity = new Map(rows.map((r) => [r.city, r]));
  const out = cities.map((c) => shape(c.city, c.label, byCity.get(c.city), c.storeCount));
  for (const r of rows) {
    if (!cities.some((c) => c.city === r.city)) out.push(shape(r.city, r.cityLabel, r, 0));
  }
  return { cities: out.map((c) => ({ ...c, thirdParty: thirdPartyCities.has(c.city) })) };
}

export async function getCityPaymentConfig(city) {
  const key = normalizeCity(city);
  if (!key) return shape("", "", null, 0);
  const [row, thirdPartyRows] = await Promise.all([
    CityPaymentConfig.findOne({ city: key }).lean(),
    CityDeliveryConfig.find({ city: key, mode: CITY_DELIVERY_MODES.THIRD_PARTY }).lean(),
  ]);
  return { ...shape(key, city, row, null), thirdParty: thirdPartyRows.length > 0 };
}

/**
 * actor: { role: "admin"|"seller", id, name, sellerCity? }
 * codMaxKg: number > 0, or null / 0 / "" for no limit.
 */
export async function setCityPaymentConfig(cityInput, body = {}, actor = {}) {
  const city = normalizeCity(cityInput);
  if (!city) throw httpError(400, "City is required");

  if (actor.role === "seller") {
    const sellerCity = normalizeCity(actor.sellerCity);
    if (!sellerCity) throw httpError(400, "Your store has no city set. Update your profile first.");
    if (sellerCity !== city) throw httpError(403, "You can only change the COD rules of your own city");
  } else if (actor.role !== "admin") {
    throw httpError(403, "Access denied");
  }

  if (typeof body.codEnabled !== "boolean") {
    throw httpError(400, "codEnabled must be true or false");
  }
  let maxKg = null;
  if (body.codMaxKg !== null && body.codMaxKg !== undefined && body.codMaxKg !== "") {
    const n = Number(body.codMaxKg);
    if (!Number.isFinite(n) || n < 0 || n > MAX_KG_CEILING) {
      throw httpError(400, `Maximum COD weight must be between 0 and ${MAX_KG_CEILING} kg (0 or empty = no limit)`);
    }
    maxKg = n > 0 ? round3(n) : null;
  }

  const change = {
    codEnabled: body.codEnabled,
    codMaxKg: maxKg,
    byRole: actor.role,
    byId: actor.id || undefined,
    byName: actor.name || undefined,
    at: new Date(),
  };

  await CityPaymentConfig.findOneAndUpdate(
    { city },
    {
      $set: {
        codEnabled: body.codEnabled,
        codMaxKg: maxKg,
        updatedByRole: actor.role,
        updatedById: actor.id || undefined,
        updatedByName: actor.name || undefined,
      },
      $setOnInsert: { cityLabel: String(cityInput).trim() },
      $push: { history: { $each: [change], $slice: -50 } },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  return getCityPaymentConfig(city);
}

/* ---------------- Cart weight ---------------- */

const WEIGHT_IN_NAME = /(\d+(?:\.\d+)?)\s*(kgs?|kilo(?:gram)?s?|g|gms?|grams?)\b/i;

/**
 * Weight of ONE piece of a hydrated cart line, in kg, or null when unknown.
 * Order of preference: weight written in the variant name ("500g", "1 kg"),
 * then the product's unit when it is g/kg (unitValue x unit).
 * Lines sold by pc/pack/box without a weight in the variant name are unknown.
 */
export function pieceWeightKg(item = {}) {
  const m = String(item.variantName || "").match(WEIGHT_IN_NAME);
  if (m) {
    const value = parseFloat(m[1]);
    if (value > 0) return /^k/i.test(m[2]) ? value : value / 1000;
  }
  const unit = String(item.unit || "").toLowerCase();
  const unitValue = Number(item.unitValue) > 0 ? Number(item.unitValue) : 1;
  if (unit === "kg") return unitValue;
  if (unit === "g") return unitValue / 1000;
  return null;
}

export function cartWeightKg(items = []) {
  let kg = 0;
  let unknownLines = 0;
  for (const item of items) {
    const each = pieceWeightKg(item);
    if (each == null) {
      unknownLines += 1;
      continue;
    }
    kg += each * (Number(item.quantity) || 0);
  }
  return { kg: round3(kg), unknownLines };
}

/* ---------------- COD check ---------------- */

/**
 * Can this checkout be paid by COD?
 * entries: pricingSnapshot.sellerBreakdownEntries ({ sellerId, items }).
 * Each store is checked against the rules of its own city.
 *
 * Returns { available, code, message, maxKg, cartKg, city }.
 */
export async function evaluateCodPolicy(entries = []) {
  const list = Array.isArray(entries) ? entries.filter((e) => e?.sellerId) : [];
  const allItems = list.flatMap((e) => e.items || []);
  const total = cartWeightKg(allItems);
  const ok = { available: true, code: null, message: null, maxKg: null, cartKg: total.kg, city: null };

  // Global switch (admin → Billing Charges). Off = no COD anywhere; city rules
  // can only narrow COD further, never turn it on past this.
  const global = await Setting.findOne({}).select("codEnabled").lean();
  if (global?.codEnabled === false) {
    return {
      ...ok,
      available: false,
      code: COD_BLOCK_CODES.GLOBAL,
      message: "Cash on Delivery is not available right now. Please pay online.",
    };
  }

  if (list.length === 0) return ok;

  const sellers = await Seller.find({ _id: { $in: list.map((e) => e.sellerId) } })
    .select("city")
    .lean();
  const cityBySeller = new Map(sellers.map((s) => [String(s._id), normalizeCity(s.city)]));
  const cities = [...new Set([...cityBySeller.values()].filter(Boolean))];
  if (cities.length === 0) return ok;

  const [rows, thirdPartyRows] = await Promise.all([
    CityPaymentConfig.find({ city: { $in: cities } }).lean(),
    CityDeliveryConfig.find({ city: { $in: cities }, mode: CITY_DELIVERY_MODES.THIRD_PARTY }).lean(),
  ]);
  const thirdPartyByCity = new Map(thirdPartyRows.map((r) => [r.city, r]));
  const ruleByCity = new Map(rows.map((r) => [r.city, r]));

  let tightestMaxKg = null;
  for (const entry of list) {
    const city = cityBySeller.get(String(entry.sellerId));
    const thirdParty = thirdPartyByCity.get(city);
    if (thirdParty) {
      const label = cityDisplayName(thirdParty.cityLabel || city);
      return {
        ...ok,
        available: false,
        code: COD_BLOCK_CODES.THIRD_PARTY,
        city: label,
        message: `Cash on Delivery is not available in ${label}. Please pay online.`,
      };
    }
    const rule = city ? ruleByCity.get(city) : null;
    if (!rule) continue;
    const label = cityDisplayName(rule.cityLabel || city);

    if (rule.codEnabled === false) {
      return {
        ...ok,
        available: false,
        code: COD_BLOCK_CODES.DISABLED,
        city: label,
        message: `Cash on Delivery is not available in ${label}. Please pay online.`,
      };
    }

    const maxKg = Number(rule.codMaxKg) > 0 ? Number(rule.codMaxKg) : null;
    if (maxKg != null) {
      tightestMaxKg = tightestMaxKg == null ? maxKg : Math.min(tightestMaxKg, maxKg);
      const storeKg = cartWeightKg(entry.items || []).kg;
      if (storeKg > maxKg) {
        return {
          ...ok,
          available: false,
          code: COD_BLOCK_CODES.WEIGHT,
          city: label,
          maxKg,
          cartKg: storeKg,
          message: `Cash on Delivery is allowed up to ${maxKg} kg per order. Your order is ${storeKg} kg, so please pay online.`,
        };
      }
    }
  }
  return { ...ok, maxKg: tightestMaxKg };
}

/** Throws 400 when a COD order breaks the city's COD rules. */
export async function assertCodAllowed(entries = []) {
  const policy = await evaluateCodPolicy(entries);
  if (!policy.available) {
    const err = httpError(400, policy.message, policy.code);
    err.codPolicy = policy;
    throw err;
  }
  return policy;
}
