import crypto from "crypto";
import jwt from "jsonwebtoken";
import Seller from "../models/seller.js";
import SellerSession from "../models/sellerSession.js";

export const REFRESH_COOKIE_NAME = "mt_srt";
const COOKIE_PATH = "/api/seller";
const DAY_MS = 24 * 60 * 60 * 1000;

const refreshTtlMs = () =>
  Math.max(1, parseInt(process.env.SELLER_REFRESH_TTL_DAYS || "365", 10)) * DAY_MS;

export const accessTokenExpiresIn = () =>
  String(process.env.SELLER_ACCESS_TOKEN_EXPIRES_IN || "7d");

export const signSellerAccessToken = (seller) =>
  jwt.sign(
    { id: seller._id, role: "seller" },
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

function isSellerApproved(seller) {
  if (!seller) return false;
  const applicationStatus =
    seller.applicationStatus || (seller.isVerified ? "approved" : "pending");
  return (
    seller.isVerified === true &&
    seller.isActive === true &&
    applicationStatus === "approved"
  );
}

/** Create a persistent session after a successful password / OTP login. */
export async function startSellerSession(req, res, seller) {
  const raw = crypto.randomBytes(48).toString("base64url");
  const ttl = refreshTtlMs();
  await SellerSession.create({
    seller: seller._id,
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
export async function refreshSellerSession(req, res) {
  const raw = readRefreshCookie(req);
  const fail = (message) => {
    clearRefreshCookie(req, res);
    const err = new Error(message);
    err.statusCode = 401;
    return err;
  };
  if (!raw) throw fail("No active session");

  const session = await SellerSession.findOne({ tokenHash: hashToken(raw) }).select(
    "+tokenHash",
  );
  if (!session || session.revokedAt || session.expiresAt <= new Date()) {
    throw fail("Session expired or revoked");
  }

  const seller = await Seller.findById(session.seller);
  if (!isSellerApproved(seller)) {
    session.revokedAt = new Date();
    await session.save();
    throw fail("Account unavailable");
  }

  const ttl = refreshTtlMs();
  session.lastUsedAt = new Date();
  session.expiresAt = new Date(Date.now() + ttl);
  await session.save();
  res.cookie(REFRESH_COOKIE_NAME, raw, cookieOptions(req, ttl));

  return { token: signSellerAccessToken(seller), seller };
}

/** Revoke the session behind the cookie (idempotent) and clear the cookie. */
export async function endSellerSession(req, res) {
  const raw = readRefreshCookie(req);
  if (raw) {
    await SellerSession.updateOne(
      { tokenHash: hashToken(raw), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  }
  clearRefreshCookie(req, res);
}
