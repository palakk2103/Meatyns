import CityDeliveryConfig, { CITY_DELIVERY_MODES } from "../../models/cityDeliveryConfig.js";
import Seller from "../../models/seller.js";
import { cityDisplayName, listStoreCities, normalizeCity } from "../categoryCityService.js";
import { DEFAULT_PROVIDER, getProvider, listProviders } from "./providers.js";

/**
 * City-wise delivery method (own delivery team vs third-party provider).
 *
 * Cities come from approved stores, so a new city shows up here as soon as
 * its first store is approved (and starts on OWN delivery until someone
 * changes it). Nothing about cities or methods is hard-coded.
 */

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function shape(cityKey, label, row, storeCount) {
  const mode = row?.mode || CITY_DELIVERY_MODES.OWN;
  return {
    city: cityKey,
    label: cityDisplayName(row?.cityLabel || label || cityKey),
    storeCount,
    mode,
    provider: mode === CITY_DELIVERY_MODES.THIRD_PARTY ? row?.provider || DEFAULT_PROVIDER : null,
    vehicleMode: row?.vehicleMode || null,
    configured: Boolean(row),
    updatedAt: row?.updatedAt || null,
    updatedBy: row?.updatedByRole
      ? { role: row.updatedByRole, name: row.updatedByName || null }
      : null,
    history: (row?.history || []).slice(-10).reverse(),
  };
}

/** All cities (from stores + any saved setting), with their delivery method. */
export async function listCityDeliveryConfigs() {
  const [cities, rows] = await Promise.all([
    listStoreCities(),
    CityDeliveryConfig.find({}).lean(),
  ]);
  const byCity = new Map(rows.map((r) => [r.city, r]));
  const out = cities.map((c) => shape(c.city, c.label, byCity.get(c.city), c.storeCount));
  // Settings saved for a city that currently has no approved store.
  for (const r of rows) {
    if (!cities.some((c) => c.city === r.city)) out.push(shape(r.city, r.cityLabel, r, 0));
  }
  return { cities: out, providers: listProviders() };
}

export async function getCityDeliveryConfig(city) {
  const key = normalizeCity(city);
  if (!key) return shape("", "", null, 0);
  const row = await CityDeliveryConfig.findOne({ city: key }).lean();
  return shape(key, city, row, null);
}

/**
 * Delivery method a new order of this store gets. Falls back to OWN when the
 * store has no city or the city was never configured.
 */
export async function resolveDeliveryModeForSeller(sellerId) {
  if (!sellerId) return { mode: CITY_DELIVERY_MODES.OWN, provider: null, city: null, vehicleMode: null };
  const seller = await Seller.findById(sellerId).select("city").lean();
  const city = normalizeCity(seller?.city);
  if (!city) return { mode: CITY_DELIVERY_MODES.OWN, provider: null, city: null, vehicleMode: null };
  const row = await CityDeliveryConfig.findOne({ city }).lean();
  if (!row || row.mode !== CITY_DELIVERY_MODES.THIRD_PARTY) {
    return { mode: CITY_DELIVERY_MODES.OWN, provider: null, city, vehicleMode: null };
  }
  const provider = getProvider(row.provider || DEFAULT_PROVIDER);
  return {
    mode: CITY_DELIVERY_MODES.THIRD_PARTY,
    provider: provider?.key || DEFAULT_PROVIDER,
    city,
    vehicleMode: row.vehicleMode || provider?.defaultVehicleMode() || null,
  };
}

/**
 * Change a city's delivery method.
 * actor: { role: "admin"|"seller", id, name, sellerCity? }
 * A seller may only change the city of their own store.
 */
export async function setCityDeliveryConfig(cityInput, { mode, provider, vehicleMode } = {}, actor = {}) {
  const city = normalizeCity(cityInput);
  if (!city) throw httpError(400, "City is required");

  if (actor.role === "seller") {
    const sellerCity = normalizeCity(actor.sellerCity);
    if (!sellerCity) throw httpError(400, "Your store has no city set. Update your profile first.");
    if (sellerCity !== city) throw httpError(403, "You can only change the delivery method of your own city");
  } else if (actor.role !== "admin") {
    throw httpError(403, "Access denied");
  }

  const nextMode = String(mode || "").toUpperCase();
  if (!Object.values(CITY_DELIVERY_MODES).includes(nextMode)) {
    throw httpError(400, `mode must be one of: ${Object.values(CITY_DELIVERY_MODES).join(", ")}`);
  }

  let providerKey = null;
  let vehicle = null;
  if (nextMode === CITY_DELIVERY_MODES.THIRD_PARTY) {
    const p = getProvider(provider || DEFAULT_PROVIDER);
    if (!p) throw httpError(400, `Unknown delivery provider: ${provider}`);
    if (!p.isConfigured()) {
      throw httpError(
        400,
        `${p.label} is not set up on the server yet (API keys missing). Ask the developer to add them first.`,
      );
    }
    if (p.describe().productionLocked) {
      throw httpError(400, `${p.label} production keys are locked on this server.`);
    }
    providerKey = p.key;
    vehicle = vehicleMode ? String(vehicleMode).trim() : p.defaultVehicleMode();
    if (!p.vehicleModes.includes(vehicle)) {
      throw httpError(400, `vehicleMode must be one of: ${p.vehicleModes.join(", ")}`);
    }
  }

  const label = String(cityInput).trim();
  const change = {
    mode: nextMode,
    provider: providerKey,
    vehicleMode: vehicle,
    byRole: actor.role,
    byId: actor.id || undefined,
    byName: actor.name || undefined,
    at: new Date(),
  };

  await CityDeliveryConfig.findOneAndUpdate(
    { city },
    {
      $set: {
        mode: nextMode,
        provider: providerKey,
        vehicleMode: vehicle,
        updatedByRole: actor.role,
        updatedById: actor.id || undefined,
        updatedByName: actor.name || undefined,
      },
      $setOnInsert: { cityLabel: label },
      $push: { history: { $each: [change], $slice: -50 } },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );

  return getCityDeliveryConfig(city);
}
