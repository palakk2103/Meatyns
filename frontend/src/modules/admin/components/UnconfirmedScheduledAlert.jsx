import React, { useEffect, useState } from 'react';
import { AlertTriangle, Phone } from 'lucide-react';
import axiosInstance from '@core/api/axios';
import { Link } from 'react-router-dom';

const POLL_MS = 30000;

/** Orders needing help: advance orders not started by the store, or any order with no rider. */
const UnconfirmedScheduledAlert = () => {
    const [orders, setOrders] = useState([]);
    const [hidden, setHidden] = useState(() => new Set());

    useEffect(() => {
        const load = () =>
            axiosInstance
                .get('/orders/admin-scheduled-unconfirmed')
                .then((res) => setOrders(res?.data?.result?.items || []))
                .catch((error) => console.error('Advance order alert fetch failed:', error));
        load();
        const timer = setInterval(load, POLL_MS);
        return () => clearInterval(timer);
    }, []);

    const visible = orders.filter((o) => !hidden.has(o.orderId));
    if (!visible.length) return null;

    return (
        <div role="alert" className="fixed bottom-24 md:bottom-6 right-4 z-[997] w-[min(92vw,24rem)] max-h-[60vh] overflow-y-auto rounded-3xl border border-rose-200 bg-white p-4 shadow-2xl">
            <div className="flex items-center gap-2 mb-3 text-rose-600">
                <AlertTriangle className="h-5 w-5" />
                <h3 className="text-sm font-black">Orders need attention</h3>
            </div>
            {visible.map((order) => (
                <div key={order.orderId} className="rounded-2xl bg-rose-50 p-3 mb-2 text-xs font-semibold text-slate-700">
                    <p className="font-black text-slate-900">#{order.orderId}</p>
                    <p className="text-rose-600 font-black">
                        {order.problem === 'NO_RIDER' ? 'No delivery partner yet' : 'Not started by store'}
                    </p>
                    <p>{order.deliveryMethod === 'SCHEDULED' ? `${order.scheduledDate} · ${order.timeSlot}` : 'Instant order'}</p>
                    <p>{order.seller?.shopName} ({order.seller?.city})</p>
                    {order.problem === 'NO_RIDER' && (
                        <Link to={`/admin/orders/view/${order.orderId}`} className="mt-2 block font-black text-slate-900 underline">
                            Assign rider
                        </Link>
                    )}
                    <div className="mt-2 flex items-center justify-between">
                        <a href={`tel:${order.seller?.phone}`} className="flex items-center gap-1 font-black text-rose-600">
                            <Phone className="h-4 w-4" /> Call {order.seller?.phone}
                        </a>
                        <button onClick={() => setHidden((s) => new Set(s).add(order.orderId))} className="text-slate-500 font-bold">
                            Hide
                        </button>
                    </div>
                </div>
            ))}
        </div>
    );
};

export default UnconfirmedScheduledAlert;
