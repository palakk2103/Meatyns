import React, { useState } from 'react';
import axiosInstance from '@core/api/axios';
import { useToast } from '@shared/components/ui/Toast';

/** Manual rider assignment for an order that no rider has accepted yet. */
const AssignRider = ({ orderId, onAssigned }) => {
    const { showToast } = useToast();
    const [riders, setRiders] = useState(null);
    const [selected, setSelected] = useState('');
    const [busy, setBusy] = useState(false);

    const loadRiders = async () => {
        setBusy(true);
        try {
            const res = await axiosInstance.get(`/orders/${orderId}/assignable-riders`);
            setRiders(res.data?.result?.items || []);
        } catch (error) {
            showToast(error.response?.data?.message || 'Could not load delivery partners', 'error');
        } finally {
            setBusy(false);
        }
    };

    const assign = async () => {
        setBusy(true);
        try {
            await axiosInstance.put(`/orders/${orderId}/assign-rider`, { deliveryBoyId: selected });
            showToast('Delivery partner assigned', 'success');
            onAssigned();
        } catch (error) {
            showToast(error.response?.data?.message || 'Could not assign delivery partner', 'error');
        } finally {
            setBusy(false);
        }
    };

    const buttonClass = 'w-full py-2.5 px-3 rounded-xl bg-slate-900 text-white text-xs font-black disabled:opacity-50';
    const rider = riders?.find((r) => r._id === selected);

    if (!riders) {
        return (
            <button type="button" onClick={loadRiders} disabled={busy} className={buttonClass}>
                {busy ? 'Loading…' : 'Assign rider'}
            </button>
        );
    }

    if (!riders.length) {
        return <p className="text-xs font-bold text-rose-600">No verified delivery partners found.</p>;
    }

    return (
        <div className="space-y-2">
            <select
                aria-label="Delivery partner"
                value={selected}
                onChange={(e) => setSelected(e.target.value)}
                className="w-full rounded-xl border border-slate-200 p-2 text-xs font-bold"
            >
                <option value="">Select delivery partner</option>
                {riders.map((r) => (
                    <option key={r._id} value={r._id}>
                        {r.name} · {r.isOnline ? 'Online' : 'Offline'}
                        {r.distanceKm != null ? ` · ${r.distanceKm} km` : ''}
                    </option>
                ))}
            </select>
            {rider?.phone && (
                <a href={`tel:${rider.phone}`} className="block text-xs font-black text-rose-600">
                    Call {rider.phone}
                </a>
            )}
            <button type="button" onClick={assign} disabled={!selected || busy} className={buttonClass}>
                {busy ? 'Assigning…' : 'Confirm assignment'}
            </button>
        </div>
    );
};

export default AssignRider;
