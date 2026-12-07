import axios from "axios";
import crypto from "crypto";

/**
 * Delhivery Direct Intracity (non-aggregator) API client — contract V6.
 *
 * Environment
 *   DELHIVERY_ENV            sandbox (default) | production
 *   DELHIVERY_ALLOW_PRODUCTION  must be "true" before production URLs are used
 *   DELHIVERY_CLIENT_ID / DELHIVERY_CLIENT_SECRET / DELHIVERY_CLIENT_CODE
 *   DELHIVERY_BASE_URL       optional override of the base URL
 *   DELHIVERY_TIMEOUT_MS     request timeout (default 15000)
 *
 * Every call needs a token (Create Token API, valid 24h). The token is cached
 * in memory and refreshed 5 minutes before expiry, or once after a 401.
 */

const BASE_URLS = Object.freeze({
  sandbox: "https://delvjkninl.sandbox.getos1.com",
  production: "https://ztietgya0i.logistax.io",
});

const PATHS = Object.freeze({
  token: "/core/api/v1/aaa/auth/client-credentials",
  create: "/local/api/proxy/v1/shipper/orders/create",
  cancel: "/local/api/proxy/v1/shipper/orders/cancel",
  confirm: "/local/api/proxy/v1/shipper/orders/confirm",
  quote: "/local/api/proxy/v1/shipper/pricing/quote",
  track: (id) => `/local/api/proxy/v1/shipper/orders/${encodeURIComponent(id)}`,
});

export const DELHIVERY_VEHICLE_MODES = Object.freeze([
  "2-wheeler",
  "3-wheeler",
  "tata-ace",
  "mini-3w",
  "8ft-pickup",
]);

export const DELHIVERY_CANCEL_REASONS = Object.freeze([
  "taking too long to assign a driver",
  "service is no longer required",
  "requested wrong vehicle",
  "requested wrong pickup or destination",
  "pickup tat breached",
  "fraudulent rider behaviour",
]);

export class DelhiveryError extends Error {
  constructor(message, { status = null, code = null, retryable = false, ambiguous = false, body = null } = {}) {
    super(message);
    this.name = "DelhiveryError";
    this.status = status;
    this.code = code;
    // retryable: safe to try again later (Delhivery answered with an error).
    this.retryable = retryable;
    // ambiguous: no answer (timeout / network); the request may have worked.
    this.ambiguous = ambiguous;
    this.body = body;
  }
}

export function getDelhiveryEnvironment() {
  const env = String(process.env.DELHIVERY_ENV || "sandbox").trim().toLowerCase();
  return env === "production" ? "production" : "sandbox";
}

export function getDelhiveryBaseUrl() {
  const env = getDelhiveryEnvironment();
  if (env === "production" && process.env.DELHIVERY_ALLOW_PRODUCTION !== "true") {
    throw new DelhiveryError(
      "Delhivery production is locked. Set DELHIVERY_ALLOW_PRODUCTION=true to use live keys.",
      { code: "PRODUCTION_LOCKED" },
    );
  }
  const override = String(process.env.DELHIVERY_BASE_URL || "").trim().replace(/\/+$/, "");
  return override || BASE_URLS[env];
}

export function isDelhiveryConfigured() {
  return Boolean(
    String(process.env.DELHIVERY_CLIENT_ID || "").trim() &&
      String(process.env.DELHIVERY_CLIENT_SECRET || "").trim() &&
      String(process.env.DELHIVERY_CLIENT_CODE || "").trim(),
  );
}

const timeoutMs = () => parseInt(process.env.DELHIVERY_TIMEOUT_MS || "15000", 10);
const requestId = () => crypto.randomUUID().replace(/-/g, "");

let tokenCache = { token: null, expiresAt: 0, baseUrl: null };
let tokenInFlight = null;

/** For tests. */
export function resetDelhiveryTokenCache() {
  tokenCache = { token: null, expiresAt: 0, baseUrl: null };
  tokenInFlight = null;
}

function toDelhiveryError(err, action) {
  if (err instanceof DelhiveryError) return err;
  const res = err?.response;
  if (!res) {
    // Timeout / DNS / connection reset: we do not know what happened.
    return new DelhiveryError(`Delhivery ${action}: no response (${err?.code || err?.message || "network error"})`, {
      code: err?.code || "NETWORK_ERROR",
      retryable: true,
      ambiguous: true,
    });
  }
  const body = res.data;
  const msg = body?.error?.message || body?.message || `HTTP ${res.status}`;
  return new DelhiveryError(`Delhivery ${action}: ${msg}`, {
    status: res.status,
    code: body?.error?.code || res.status,
    // 4xx (except 401/408/429) are payload problems — retrying will not help.
    retryable: res.status >= 500 || [401, 408, 429].includes(res.status),
    body,
  });
}

async function fetchToken() {
  if (!isDelhiveryConfigured()) {
    throw new DelhiveryError("Delhivery credentials are not configured", { code: "NOT_CONFIGURED" });
  }
  const baseUrl = getDelhiveryBaseUrl();
  try {
    const res = await axios.post(
      `${baseUrl}${PATHS.token}`,
      {
        clientId: process.env.DELHIVERY_CLIENT_ID.trim(),
        clientSecret: process.env.DELHIVERY_CLIENT_SECRET.trim(),
        audience: "platform:app:coreos",
      },
      {
        headers: { "Content-Type": "application/json", "X-COREOS-REQUEST-ID": requestId() },
        timeout: timeoutMs(),
      },
    );
    const data = res.data?.data || {};
    if (!data.accessToken) {
      throw new DelhiveryError("Delhivery token: response had no accessToken", { status: res.status, body: res.data });
    }
    const ttlSec = Number(data.expiresIn) > 0 ? Number(data.expiresIn) : 3600;
    tokenCache = {
      token: data.accessToken,
      // refresh 5 min early (or at half-life for short tokens)
      expiresAt: Date.now() + Math.max(ttlSec * 500, (ttlSec - 300) * 1000),
      baseUrl,
    };
    return tokenCache.token;
  } catch (err) {
    throw toDelhiveryError(err, "token");
  }
}

export async function getDelhiveryToken({ force = false } = {}) {
  const baseUrl = getDelhiveryBaseUrl();
  if (!force && tokenCache.token && tokenCache.baseUrl === baseUrl && Date.now() < tokenCache.expiresAt) {
    return tokenCache.token;
  }
  if (!tokenInFlight) {
    tokenInFlight = fetchToken().finally(() => {
      tokenInFlight = null;
    });
  }
  return tokenInFlight;
}

async function call(method, path, { data, action }) {
  const baseUrl = getDelhiveryBaseUrl();
  const send = async (token) =>
    axios.request({
      method,
      url: `${baseUrl}${path}`,
      data,
      headers: {
        "Content-Type": "application/json",
        accept: "application/json",
        "X-COREOS-ACCESS": token,
        "X-COREOS-REQUEST-ID": requestId(),
        "X-CLIENT-CODE": String(process.env.DELHIVERY_CLIENT_CODE || "").trim(),
      },
      timeout: timeoutMs(),
    });

  let token = await getDelhiveryToken();
  try {
    const res = await send(token);
    return res.data;
  } catch (err) {
    if (err?.response?.status === 401) {
      // Token expired early or was revoked: refresh once and retry.
      token = await getDelhiveryToken({ force: true });
      try {
        const res = await send(token);
        return res.data;
      } catch (err2) {
        throw toDelhiveryError(err2, action);
      }
    }
    throw toDelhiveryError(err, action);
  }
}

function unwrap(body, action) {
  if (body && body.success === false) {
    throw new DelhiveryError(`Delhivery ${action}: ${body?.error?.message || "request failed"}`, {
      code: body?.error?.code,
      body,
    });
  }
  return body?.data ?? body;
}

/** Create Order API. Returns { orderId, raw }. */
export async function createDelhiveryOrder(payload) {
  const body = await call("post", PATHS.create, { data: payload, action: "create order" });
  const data = unwrap(body, "create order");
  const orderId = data?.order_id || data?.orderId;
  if (!orderId) {
    throw new DelhiveryError("Delhivery create order: response had no order_id", { body });
  }
  return { orderId: String(orderId), raw: data };
}

/** Cancel Order API. */
export async function cancelDelhiveryOrder(orderId, cancellationReason = "service is no longer required") {
  const reason = DELHIVERY_CANCEL_REASONS.includes(cancellationReason)
    ? cancellationReason
    : "service is no longer required";
  const body = await call("post", PATHS.cancel, {
    data: { orderId, cancellationReason: reason },
    action: "cancel order",
  });
  return unwrap(body, "cancel order");
}

/** Track Order API — returns the order data object. */
export async function trackDelhiveryOrder(orderId) {
  const body = await call("get", PATHS.track(orderId), { action: "track order" });
  return unwrap(body, "track order");
}

/** Get Quote API. */
export async function getDelhiveryQuote(payload) {
  const body = await call("post", PATHS.quote, { data: payload, action: "quote" });
  return unwrap(body, "quote");
}

/** Confirm Order API (readyToShip). */
export async function confirmDelhiveryOrder(orderId, readyToShip = true) {
  const body = await call("post", PATHS.confirm, {
    data: { orderId, readyToShip: Boolean(readyToShip) },
    action: "confirm order",
  });
  return unwrap(body, "confirm order");
}

/** Webhook auth: Delhivery echoes our xApiKey back in the X-Api-Key header. */
export function getDelhiveryWebhookApiKey() {
  return String(process.env.DELHIVERY_WEBHOOK_API_KEY || "").trim();
}

export function verifyDelhiveryWebhookKey(headerValue) {
  const expected = getDelhiveryWebhookApiKey();
  const got = String(headerValue || "");
  if (!expected || !got) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(got);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Public URL Delhivery posts webhooks to, or null when not set. */
export function getDelhiveryWebhookUrl() {
  const explicit = String(process.env.DELHIVERY_WEBHOOK_URL || "").trim();
  if (explicit) return explicit;
  const base = String(process.env.PUBLIC_API_BASE_URL || process.env.BACKEND_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  return base ? `${base}/api/webhooks/delhivery` : null;
}

export function describeDelhiveryConfig() {
  let baseUrl = null;
  let locked = false;
  try {
    baseUrl = getDelhiveryBaseUrl();
  } catch {
    locked = true;
  }
  return {
    environment: getDelhiveryEnvironment(),
    productionLocked: locked,
    baseUrl,
    configured: isDelhiveryConfigured(),
    webhookUrl: getDelhiveryWebhookUrl(),
    webhookAuth: Boolean(getDelhiveryWebhookApiKey()),
  };
}
