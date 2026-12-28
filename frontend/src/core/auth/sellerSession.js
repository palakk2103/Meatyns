/**
 * sellerSession.js — persistent seller partner login.
 *
 * The seller's long-lived credential is an HttpOnly refresh cookie set by the
 * API (never readable from JS). This module exchanges it for fresh access
 * tokens, de-duplicating concurrent refreshes (single-flight), and notifies
 * AuthContext when the session changes.
 */
import axios from 'axios';
import { resolveApiBaseUrl } from '@core/api/resolveApiBaseUrl';
import { rawGet, rawSet, rawRemove, STORAGE_KEYS } from '@core/utils/storage';
import { REFRESH_RESULT, msUntilExpiry } from '@core/auth/customerSession';

export { REFRESH_RESULT, msUntilExpiry };

const listeners = new Set();
let inFlight = null;

export function subscribeSellerSession(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
}

const emit = (event) => {
    listeners.forEach((cb) => {
        try {
            cb(event);
        } catch {
            /* listener errors must not break auth */
        }
    });
};

export const hasSellerSessionHint = () => rawGet(STORAGE_KEYS.AUTH_SELLER_SESSION) === '1';
export const markSellerSession = () => rawSet(STORAGE_KEYS.AUTH_SELLER_SESSION, '1');
export const clearSellerSessionHint = () => rawRemove(STORAGE_KEYS.AUTH_SELLER_SESSION);

/** Drop local seller credentials (does not touch the server). */
export function clearLocalSellerAuth() {
    rawRemove(STORAGE_KEYS.AUTH_SELLER);
    clearSellerSessionHint();
    emit({ type: 'invalid' });
}

/**
 * Exchange the refresh cookie for a new access token. Concurrent callers share
 * one request. Resolves to { status, token? } and never throws.
 */
export function refreshSellerAccessToken() {
    if (inFlight) return inFlight;

    inFlight = axios
        .post(`${resolveApiBaseUrl()}/seller/refresh`, null, {
            withCredentials: true,
            timeout: 15000,
        })
        .then((response) => {
            const token = response?.data?.result?.token;
            if (!token) return { status: REFRESH_RESULT.TRANSIENT };
            rawSet(STORAGE_KEYS.AUTH_SELLER, token);
            markSellerSession();
            emit({ type: 'refreshed', token });
            return { status: REFRESH_RESULT.OK, token };
        })
        .catch((error) => {
            const status = error?.response?.status;
            if (status === 401 || status === 403) {
                clearLocalSellerAuth();
                return { status: REFRESH_RESULT.INVALID };
            }
            // Offline, timeout, 5xx, 429: never log the seller out for these.
            return { status: REFRESH_RESULT.TRANSIENT };
        })
        .finally(() => {
            inFlight = null;
        });

    return inFlight;
}

/** Revoke the server session and clear the cookie. Best effort, never throws. */
export async function endSellerSessionRemote() {
    try {
        await axios.post(`${resolveApiBaseUrl()}/seller/logout`, null, {
            withCredentials: true,
            timeout: 5000,
        });
    } catch {
        /* local logout proceeds regardless */
    }
}
