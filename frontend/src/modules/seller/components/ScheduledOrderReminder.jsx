import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlarmClock, Check } from 'lucide-react';
import { toast } from 'sonner';
import { sellerApi } from '@/modules/seller/services/sellerApi';
import { getOrderSocket, onSellerOrderNew } from '@/core/services/orderSocket';
import { createSocketTokenReader } from '@core/utils/authStorage';
import { STORAGE_KEYS } from '@core/utils/storage';
import orderAlertSound from '@/assets/sounds/order_alert.mp3';

const POLL_MS = 30000;
const SNOOZE_MS = 5 * 60 * 1000;

const formatDay = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? ''
        : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

const formatBookedAt = (value) => {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? ''
        : date.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
};

/**
 * Pops up 1 hour before an advance order's slot. Accepting it starts the normal
 * flow (our riders are alerted, or the order waits to be packed for a partner).
 */
const ScheduledOrderReminder = () => {
    const [orders, setOrders] = useState([]);
    const [snoozed, setSnoozed] = useState({});
    const [busy, setBusy] = useState(false);
    const audioRef = useRef(null);

    const load = useCallback(async () => {
        try {
            const res = await sellerApi.getDueScheduledOrders();
            setOrders(res?.data?.result?.items || []);
        } catch (error) {
            console.error('Advance order reminder fetch failed:', error);
        }
    }, []);

    useEffect(() => {
        load();
        const timer = setInterval(load, POLL_MS);
        const getToken = createSocketTokenReader(STORAGE_KEYS.AUTH_SELLER);
        getOrderSocket(getToken);
        const unsubscribe = onSellerOrderNew(getToken, load);
        return () => {
            clearInterval(timer);
            unsubscribe();
        };
    }, [load]);

    const order = orders.find((o) => !(snoozed[o.orderId] > Date.now()));
    const orderId = order?.orderId;

    useEffect(() => {
        if (!orderId) return undefined;
        if (!audioRef.current) {
            audioRef.current = new Audio(orderAlertSound);
            audioRef.current.loop = true;
        }
        const audio = audioRef.current;
        audio.play().catch(() => { });
        return () => {
            audio.pause();
            audio.currentTime = 0;
        };
    }, [orderId]);

    if (!order) return null;

    const accept = async () => {
        setBusy(true);
        try {
            await sellerApi.updateOrderStatus(order.orderId, { status: 'confirmed' });
            toast.success(`Order #${order.orderId} started. Please pack it now.`);
            setOrders((list) => list.filter((o) => o.orderId !== order.orderId));
        } catch (error) {
            toast.error(error?.response?.data?.message || 'Failed to accept order');
            load();
        } finally {
            setBusy(false);
        }
    };

    const address = order.address || {};

    return (
        <div className="fixed inset-0 z-[998] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
            <div className="bg-white rounded-3xl p-6 max-w-md w-full max-h-[90vh] overflow-y-auto shadow-2xl">
                <div className="flex flex-col items-center text-center mb-4">
                    <div className="h-16 w-16 bg-amber-100 rounded-full flex items-center justify-center mb-3 animate-bounce">
                        <AlarmClock className="h-8 w-8 text-amber-600" />
                    </div>
                    <h2 className="text-xl font-black text-slate-900">Advance Order Reminder</h2>
                    <p className="text-sm text-slate-600 font-medium">
                        Order <span className="font-bold text-primary">#{order.orderId}</span>
                    </p>
                </div>

                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-3 mb-3 text-center">
                    <p className="text-sm font-black text-slate-900">Deliver on {formatDay(`${order.scheduledDate}T00:00:00+05:30`)}</p>
                    <p className="text-sm font-black text-amber-700">{order.timeSlot || `${order.scheduledStartTime} – ${order.scheduledEndTime}`}</p>
                    <p className="text-xs font-semibold text-slate-600 mt-1">Booked on {formatBookedAt(order.createdAt)}</p>
                </div>

                <div className="bg-slate-50 rounded-2xl p-3 mb-3 text-sm">
                    {(order.items || []).map((item, index) => (
                        <div key={index} className="flex justify-between gap-3 py-0.5">
                            <span className="font-semibold text-slate-800">{item.name} × {item.quantity}</span>
                            <span className="font-bold text-slate-600">₹{(item.price || 0) * (item.quantity || 1)}</span>
                        </div>
                    ))}
                    <div className="flex justify-between border-t border-slate-200 mt-2 pt-2 font-black text-slate-900">
                        <span>Total ({order.paymentMode === 'ONLINE' ? 'Paid online' : 'Cash on delivery'})</span>
                        <span>₹{order.pricing?.total ?? 0}</span>
                    </div>
                </div>

                <div className="bg-slate-50 rounded-2xl p-3 mb-4 text-xs font-semibold text-slate-700">
                    <p className="font-black text-slate-900">{address.name || order.customer?.name} · {address.phone || order.customer?.phone}</p>
                    <p>{address.address}{address.landmark ? ` (${address.landmark})` : ''}</p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <button
                        onClick={() => setSnoozed((s) => ({ ...s, [order.orderId]: Date.now() + SNOOZE_MS }))}
                        className="py-3 rounded-2xl bg-slate-100 text-slate-600 font-bold"
                    >
                        Remind in 5 min
                    </button>
                    <button
                        onClick={accept}
                        disabled={busy}
                        className="flex items-center justify-center gap-2 py-3 rounded-2xl bg-primary text-primary-foreground font-bold disabled:opacity-60"
                    >
                        <Check className="h-5 w-5" />
                        Accept & Pack
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ScheduledOrderReminder;
