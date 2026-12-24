const AUTO_PRINT_KEY = 'meatyns_seller_auto_print';
const PRINTED_ORDERS_KEY = 'meatyns_seller_printed_orders';
const MAX_TRACKED_ORDER_IDS = 200;

export const AUTO_PRINT_CHANGE_EVENT = 'seller-auto-print-changed';

export function isSellerAutoPrintEnabled() {
    try {
        return localStorage.getItem(AUTO_PRINT_KEY) === 'true';
    } catch {
        return false;
    }
}

export function setSellerAutoPrintEnabled(enabled) {
    const next = Boolean(enabled);
    try {
        localStorage.setItem(AUTO_PRINT_KEY, next ? 'true' : 'false');
    } catch {
        /* ignore storage errors */
    }
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(AUTO_PRINT_CHANGE_EVENT, { detail: { enabled: next } }));
    }
    return next;
}

function readPrintedOrderIds() {
    try {
        const raw = localStorage.getItem(PRINTED_ORDERS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
        return [];
    }
}

export function hasOrderBeenAutoPrinted(orderId) {
    if (!orderId) return false;
    const id = String(orderId);
    return readPrintedOrderIds().includes(id);
}

export function markOrderAutoPrinted(orderId) {
    if (!orderId) return;
    const id = String(orderId);
    try {
        const current = readPrintedOrderIds().filter((item) => item !== id);
        current.push(id);
        const trimmed = current.slice(-MAX_TRACKED_ORDER_IDS);
        localStorage.setItem(PRINTED_ORDERS_KEY, JSON.stringify(trimmed));
    } catch {
        /* ignore storage errors */
    }
}
