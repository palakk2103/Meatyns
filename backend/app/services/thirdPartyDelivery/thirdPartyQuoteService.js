import Seller from "../../models/seller.js";
import logger from "../logger.js";
import { resolveDeliveryModeForSeller } from "./cityDeliveryConfigService.js";
import { getDelhiveryQuote, isDelhiveryConfigured } from "./delhiveryClient.js";

/**
 * Customer delivery fee for stores in a THIRD_PARTY city: the provider's quote
 * (plus THIRD_PARTY_FEE_MARKUP, default 0) instead of our km / slab settings.
 *
 *  - address the provider does not serve -> checkout is refused
 *  - provider down / not answering       -> returns a null fee, so the caller
 *    keeps our own fee and sales continue
 */

const CACHE_TTL_MS = 10 * 60 * 1000; // same price on the cards, bill and order
const CACHE_MAX = 2000;
const cache = new Map();

const markup = () => Math.max(0, Number(process.env.THIRD_PARTY_FEE_MARKUP) || 0);
const waitMs = () => parseInt(process.env.DELHIVERY_QUOTE_TIMEOUT_MS || "6000", 10);

/** For tests. */
export function resetThirdPartyQuoteCache() {
  cache.clear();
}

const digits10 = (phone) => String(phone || "").replace(/\D/g, "").slice(-10);

function point(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln) || (!la && !ln)) return null;
  return { latitude: la.toFixed(5), longitude: ln.toFixed(5) };
}

function notServiceable() {
  const err = new Error(
    "Delivery is not available at this address. Please choose another address.",
  );
  err.statusCode = 400;
  err.code = "LOCATION_NOT_SERVICEABLE";
  return err;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("quote timed out")), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function fareFor(data, vehicleMode) {
  const priced = (data?.vehicles || []).filter((v) => Number(v?.fare?.amount) > 0);
  if (!priced.length) return null;
  const match = priced.find((v) => v.type === vehicleMode);
  return Number((match || priced[0]).fare.amount);
}

/**
 * null  -> store is on own delivery (nothing changes)
 * { fee, providerFare } -> third-party city; both null when no quote could be
 * had, meaning "charge our own fee".
 */
export async function getThirdPartyDeliveryFee({ sellerId, location, address = null }) {
  const mode = await resolveDeliveryModeForSeller(sellerId);
  if (mode.mode !== "THIRD_PARTY") return null;

  const noQuote = { fee: null, providerFare: null };
  const drop = point(location?.lat, location?.lng);
  if (!drop || !isDelhiveryConfigured()) return noQuote;

  const seller = await Seller.findById(sellerId).select("location").lean();
  const [lng, lat] = seller?.location?.coordinates || [];
  const pickup = point(lat, lng);
  if (!pickup) return noQuote;

  const key = [pickup.latitude, pickup.longitude, drop.latitude, drop.longitude, mode.vehicleMode].join("|");
  let hit = cache.get(key);

  if (!hit || hit.expiresAt <= Date.now()) {
    try {
      const data = await withTimeout(
        getDelhiveryQuote({
          pickupDetails: { geoLocation: pickup },
          dropDetails: { geoLocation: drop },
          customerDetails: {
            customerName: String(address?.name || "Customer").slice(0, 100),
            countryCode: "+91",
            phoneNumber: digits10(address?.phone) || "9000000000",
          },
        }),
        waitMs(),
      );
      const fare = fareFor(data, mode.vehicleMode);
      if (fare == null) throw new Error("quote had no fare");
      hit = { fare, expiresAt: Date.now() + CACHE_TTL_MS };
    } catch (err) {
      if (/serviceab/i.test(String(err.message))) throw notServiceable();
      logger.warn("Third-party quote failed; using own delivery fee", {
        sellerId: String(sellerId),
        error: err.message,
      });
      return noQuote;
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, hit);
  }

  // Whole rupees, rounded up so we never charge below the quote.
  return { fee: Math.ceil(hit.fare + markup()), providerFare: hit.fare };
}
