/**
 * deliverySession.js — persistent delivery partner login.
 *
 * The rider's long-lived credential is an HttpOnly refresh cookie set by the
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

export function subscribeDeliverySession(cb) {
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

export const hasDeliverySessionHint = () => rawGet(STORAGE_KEYS.AUTH_DELIVERY_SESSION) === '1';
export const markDeliverySession = () => rawSet(STORAGE_KEYS.AUTH_DELIVERY_SESSION, '1');
export const clearDeliverySessionHint = () => rawRemove(STORAGE_KEYS.AUTH_DELIVERY_SESSION);

/** Drop local delivery credentials (does not touch the server). */
export function clearLocalDeliveryAuth() {
    rawRemove(STORAGE_KEYS.AUTH_DELIVERY);
    clearDeliverySessionHint();
    emit({ type: 'invalid' });
}

/**
 * Exchange the refresh cookie for a new access token. Concurrent callers share
 * one request. Resolves to { status, token? } and never throws.
 */
export function refreshDeliveryAccessToken() {
    if (inFlight) return inFlight;

    inFlight = axios
        .post(`${resolveApiBaseUrl()}/delivery/refresh`, null, {
            withCredentials: true,
            timeout: 15000,
        })
        .then((response) => {
            const token = response?.data?.result?.token;
            if (!token) return { status: REFRESH_RESULT.TRANSIENT };
            rawSet(STORAGE_KEYS.AUTH_DELIVERY, token);
            markDeliverySession();
            emit({ type: 'refreshed', token });
            return { status: REFRESH_RESULT.OK, token };
        })
        .catch((error) => {
            const status = error?.response?.status;
            if (status === 401 || status === 403) {
                clearLocalDeliveryAuth();
                return { status: REFRESH_RESULT.INVALID };
            }
            // Offline, timeout, 5xx, 429: never log the rider out for these.
            return { status: REFRESH_RESULT.TRANSIENT };
        })
        .finally(() => {
            inFlight = null;
        });

    return inFlight;
}

/** Revoke the server session and clear the cookie. Best effort, never throws. */
export async function endDeliverySessionRemote() {
    try {
        await axios.post(`${resolveApiBaseUrl()}/delivery/logout`, null, {
            withCredentials: true,
            timeout: 5000,
        });
    } catch {
        /* local logout proceeds regardless */
    }
}
