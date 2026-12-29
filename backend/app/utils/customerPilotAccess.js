/**
 * CUSTOMER PILOT ACCESS (city-based launch & testing lock for the customer app).
 *
 * While pilot mode is ON:
 * - Phone numbers in PILOT_PHONES / CUSTOMER_PILOT_PHONES can ALWAYS log in,
 *   browse, and order from ANY city (even non-live cities like Kolhapur).
 * - Other customers are allowed ONLY when their location / serving outlet is
 *   in a live city (CUSTOMER_LIVE_CITIES, defaulting to "pune").
 * - Customers in non-live cities (e.g. Kolhapur) are shown PILOT_ACCESS_MESSAGE
 *   ("We're launching soon!"). Seller, admin and delivery are NOT affected.
 *
 * How to switch back to normal (open to all cities): set CUSTOMER_PILOT_MODE=off
 * (or CUSTOMER_LIVE_CITIES=*) in backend env and restart the backend.
 */
import Customer from "../models/customer.js";
import Seller from "../models/seller.js";
import { resolveSelectedSellerForCustomer } from "../services/customerVisibilityService.js";
import { normalizePhoneNumber } from "./phone.js";

// ---------------------------------------------------------------------------
// ALLOWED TEST NUMBERS (always allowed in every city). Add/remove 10-digit
// numbers here or via env var CUSTOMER_PILOT_PHONES (comma separated).
// ---------------------------------------------------------------------------
const PILOT_PHONES = [
  "8770620342",
  "7558598590",
  "7841849908",
  "9096533667",
  "9011571573",
];

// Cities where the customer app is live for everyone (within seller radius).
// Empty by default so the customer app stays in testing/pilot mode everywhere.
// Override via env var CUSTOMER_LIVE_CITIES (comma separated, or "*" for all).
const DEFAULT_LIVE_CITIES = [];

export const PILOT_ACCESS_CODE = "PILOT_ACCESS_ONLY";
export const PILOT_ACCESS_TITLE = "We're launching soon!";
export const PILOT_ACCESS_MESSAGE =
  "Thank you for your interest in Meatyns! We're not live in your city yet. We're launching very soon, please check back shortly.";

/** ON by default. Set CUSTOMER_PILOT_MODE=off (or false/0) to open the app to everyone. */
export function isCustomerPilotModeOn() {
  const raw = process.env.CUSTOMER_PILOT_MODE;
  if (raw == null || String(raw).trim() === "") {
    // Unit tests exercise the normal flow unless they opt in explicitly.
    return process.env.NODE_ENV !== "test";
  }
  return !["off", "false", "0", "no"].includes(String(raw).trim().toLowerCase());
}

export async function isAppReviewCodOnlyCustomer(customerId, session = null) {
  if (!customerId) return false;
  const rawEnv = process.env.APP_REVIEW_COD_ONLY_PHONES;
  if (rawEnv != null && ["off", "false", "0", "no"].includes(String(rawEnv).trim().toLowerCase())) {
    return false;
  }
  const allowedPhones =
    rawEnv == null || String(rawEnv).trim() === ""
      ? ["8770620342"]
      : String(rawEnv)
          .split(",")
          .map((p) => normalizePhoneNumber(p))
          .filter(Boolean);
  if (allowedPhones.length === 0) return false;

  const query = Customer.findById(customerId).select("phone");
  if (session) query.session(session);
  const customer = await query.lean();
  const phone = normalizePhoneNumber(customer?.phone);
  return Boolean(phone && allowedPhones.includes(phone));
}

export function normalizePilotCity(value) {
  return String(value ?? "").trim().toLowerCase();
}

function liveCitySet() {
  const raw = process.env.CUSTOMER_LIVE_CITIES;
  const list =
    raw == null || String(raw).trim() === ""
      ? DEFAULT_LIVE_CITIES
      : String(raw)
          .split(",")
          .map((c) => c.trim())
          .filter(Boolean);
  return new Set(list.map(normalizePilotCity).filter(Boolean));
}

/** True when pilot mode is off, or `city` is in the live-cities list. */
export function isCityLive(city) {
  if (!isCustomerPilotModeOn()) return true;
  const cities = liveCitySet();
  if (cities.has("*") || cities.has("all")) return true;
  const normalized = normalizePilotCity(city);
  return Boolean(normalized) && cities.has(normalized);
}

function allowedPhoneSet() {
  const fromEnv = String(process.env.CUSTOMER_PILOT_PHONES || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  return new Set(
    [...PILOT_PHONES, ...fromEnv].map(normalizePhoneNumber).filter(Boolean),
  );
}

/** True when pilot mode is off, or the phone is on the test allow-list. */
export function isPilotAllowedPhone(rawPhone) {
  if (!isCustomerPilotModeOn()) return true;
  const phone = normalizePhoneNumber(rawPhone);
  return Boolean(phone) && allowedPhoneSet().has(phone);
}

export function createPilotAccessError() {
  const err = new Error(PILOT_ACCESS_MESSAGE);
  err.statusCode = 403;
  err.code = PILOT_ACCESS_CODE;
  err.providerCode = PILOT_ACCESS_CODE; // read by modules/otp controller
  return err;
}

/** Throws a 403 pilot error unless the phone is on the test allow-list (or pilot is off). */
export function assertPilotAllowedPhone(rawPhone) {
  if (!isPilotAllowedPhone(rawPhone)) throw createPilotAccessError();
}

/**
 * Resolves whether (lat, lng, city) is in a live city.
 * Checks the serving outlet's city first (respecting seller serviceRadius),
 * then falls back to the provided `city` string when no outlet covers the point.
 */
export async function isLocationInLiveCity({ lat, lng, city } = {}) {
  if (!isCustomerPilotModeOn()) return true;
  const cities = liveCitySet();
  if (cities.has("*") || cities.has("all")) return true;

  const numLat = Number(lat);
  const numLng = Number(lng);
  const hasCoords =
    lat !== undefined &&
    lat !== null &&
    lat !== "" &&
    lng !== undefined &&
    lng !== null &&
    lng !== "" &&
    Number.isFinite(numLat) &&
    Number.isFinite(numLng);

  if (hasCoords) {
    const selected = await resolveSelectedSellerForCustomer(numLat, numLng);
    if (selected?.sellerId) {
      const seller = await Seller.findById(selected.sellerId).select("city").lean();
      return isCityLive(seller?.city);
    }
  }

  if (city) {
    return isCityLive(city);
  }

  return false;
}

/**
 * Location-aware pilot check for auth/OTP flows.
 * Test numbers (PILOT_PHONES) always pass; all other numbers pass only if
 * their location/city is live (e.g. Pune).
 */
export async function assertPilotAllowedAccess({ phone, lat, lng, city } = {}) {
  if (!isCustomerPilotModeOn()) return;
  if (phone && isPilotAllowedPhone(phone)) return;
  const live = await isLocationInLiveCity({ lat, lng, city });
  if (!live) throw createPilotAccessError();
}

/**
 * Check for an existing customer account (email/password/session/order/subscription paths).
 * - `allowNonCustomer`: lets admin/seller/delivery accounts through.
 * - When `lat`/`lng`/`city` are supplied (e.g. order placement), enforces live-city
 *   for non-test numbers.
 * - When no location is supplied (e.g. session refresh), allows if the phone is on
 *   the test list OR if the account has no blocking non-live city restriction
 *   (so Pune customers aren't logged out on refresh before saving an address).
 */
export async function assertPilotAllowedCustomer(
  customerOrId,
  { allowNonCustomer = false, lat, lng, city, allowWithoutLocation = false } = {},
) {
  if (!isCustomerPilotModeOn()) return;
  let customer = customerOrId;
  if (!customer || typeof customer !== "object" || !("phone" in customer)) {
    customer = customerOrId
      ? await Customer.findById(customerOrId).select("phone addresses").lean()
      : null;
  }
  if (!customer) {
    if (allowNonCustomer) return;
    throw createPilotAccessError();
  }
  if (isPilotAllowedPhone(customer.phone)) return;

  const hasLocationInput =
    (lat !== undefined && lat !== null && lat !== "" && lng !== undefined && lng !== null && lng !== "") ||
    Boolean(city);

  if (hasLocationInput) {
    const live = await isLocationInLiveCity({ lat, lng, city });
    if (!live) throw createPilotAccessError();
    return;
  }

  // No location passed (e.g., session refresh / email login without coords):
  // If customer has saved addresses, allow if at least one is in a live city;
  // if they have saved addresses and ALL are in non-live cities (e.g. Kolhapur), block.
  const addresses = Array.isArray(customer.addresses) ? customer.addresses : [];
  if (addresses.length > 0) {
    const anyLiveAddress = addresses.some((addr) => isCityLive(addr?.city));
    if (!anyLiveAddress) throw createPilotAccessError();
    return;
  }

  if (!allowWithoutLocation) {
    throw createPilotAccessError();
  }
}

/** Response body for a blocked request (frontend shows the "launching soon" dialog on this code). */
export function pilotAccessResponseData() {
  return { code: PILOT_ACCESS_CODE, title: PILOT_ACCESS_TITLE, message: PILOT_ACCESS_MESSAGE };
}
