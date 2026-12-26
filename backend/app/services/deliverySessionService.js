import crypto from "crypto";
import jwt from "jsonwebtoken";
import Delivery from "../models/delivery.js";
import DeliverySession from "../models/deliverySession.js";
import { getDeliveryApprovalState } from "../utils/deliveryApproval.js";

export const REFRESH_COOKIE_NAME = "mt_drt";
const COOKIE_PATH = "/api/delivery";
const DAY_MS = 24 * 60 * 60 * 1000;

const refreshTtlMs = () =>
  Math.max(1, parseInt(process.env.DELIVERY_REFRESH_TTL_DAYS || "365", 10)) * DAY_MS;

export const accessTokenExpiresIn = () =>
  String(process.env.DELIVERY_ACCESS_TOKEN_EXPIRES_IN || "7d");

export const signDeliveryAccessToken = (delivery) =>
  jwt.sign(
    { id: delivery._id, role: "delivery" },
    String(process.env.JWT_SECRET || "").trim(),
    { expiresIn: accessTokenExpiresIn() },
  );

const hashToken = (raw) => crypto.createHash("sha256").update(raw).digest("hex");

function cookieOptions(req, maxAge) {
  const isProd = process.env.NODE_ENV === "production";
  const configured = String(process.env.COOKIE_SAMESITE || "").toLowerCase();
  let sameSite = ["lax", "strict", "none"].includes(configured)
    ? configured
    : isProd
      ? "none"
      : "lax";
  const secure = isProd || sameSite === "none" || Boolean(req?.secure);
  if (sameSite === "none" && !secure) sameSite = "lax";
  const opts = { httpOnly: true, secure, sameSite, path: COOKIE_PATH };
  if (process.env.COOKIE_DOMAIN) opts.domain = process.env.COOKIE_DOMAIN;
  if (maxAge != null) opts.maxAge = maxAge;
  return opts;
}

export function readRefreshCookie(req) {
  const header = String(req.headers?.cookie || "");
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === REFRESH_COOKIE_NAME) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function clearRefreshCookie(req, res) {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieOptions(req));
}

/** Create a persistent session after a successful OTP / password login. */
export async function startDeliverySession(req, res, delivery) {
  const raw = crypto.randomBytes(48).toString("base64url");
  const ttl = refreshTtlMs();
  await DeliverySession.create({
    delivery: delivery._id,
    tokenHash: hashToken(raw),
    expiresAt: new Date(Date.now() + ttl),
    userAgent: String(req.headers?.["user-agent"] || "").slice(0, 300),
    ipAddress: String(req.ip || ""),
  });
  res.cookie(REFRESH_COOKIE_NAME, raw, cookieOptions(req, ttl));
}

/**
 * Exchange a valid refresh cookie for a fresh access token.
 * The refresh token is not rotated per call so concurrent requests cannot
 * invalidate each other; expiry slides forward on use and logout revokes it.
 */
export async function refreshDeliverySession(req, res) {
  const raw = readRefreshCookie(req);
  const fail = (message) => {
    clearRefreshCookie(req, res);
    const err = new Error(message);
    err.statusCode = 401;
    return err;
  };
  if (!raw) throw fail("No active session");

  const session = await DeliverySession.findOne({ tokenHash: hashToken(raw) }).select(
    "+tokenHash",
  );
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    throw fail("Session expired or revoked");
  }

  const delivery = await Delivery.findById(session.delivery);
  const { isApproved } = getDeliveryApprovalState(delivery);
  if (!delivery || delivery.applicationStatus === "deactivated" || !isApproved) {
    session.revokedAt = new Date();
    await session.save();
    throw fail("Account unavailable");
  }

  const ttl = refreshTtlMs();
  session.lastUsedAt = new Date();
  session.expiresAt = new Date(Date.now() + ttl);
  await session.save();
  res.cookie(REFRESH_COOKIE_NAME, raw, cookieOptions(req, ttl));

  return { token: signDeliveryAccessToken(delivery), delivery };
}

/** Revoke the session behind the cookie (idempotent) and clear the cookie. */
export async function endDeliverySession(req, res) {
  const raw = readRefreshCookie(req);
  if (raw) {
    await DeliverySession.updateOne(
      { tokenHash: hashToken(raw), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  }
  clearRefreshCookie(req, res);
}
