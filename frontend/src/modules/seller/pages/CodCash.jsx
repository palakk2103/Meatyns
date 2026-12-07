import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { sellerCodCashApi } from "../services/codCashApi";
import { openRazorpayCheckout } from "@shared/utils/razorpayCheckout";

const RUPEE = "₹";
const fmt = (n) => `${RUPEE}${Number(n || 0).toLocaleString("en-IN")}`;
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

// Full class names so Tailwind keeps them.
const TONES = {
  slate: "border-slate-200 text-slate-600",
  emerald: "border-emerald-100 text-emerald-600",
  violet: "border-violet-100 text-violet-600",
  orange: "border-orange-200 text-orange-600",
};

const Stat = ({ label, value, tone = "slate", hint }) => (
  <div className={`rounded-2xl border p-4 bg-white ${TONES[tone]}`}>
    <p className="text-xs font-bold uppercase tracking-wide">{label}</p>
    <p className="text-2xl font-black text-slate-900 mt-1">{value}</p>
    {hint && <p className="text-xs text-slate-500 mt-1">{hint}</p>}
  </div>
);

const STATUS_LABEL = {
  CONFIRMED: "Received",
  CANCELLED: "Cancelled by admin",
  PENDING_SELLER: "Waiting for you",
  DISPUTED: "Reported to admin",
  REQUESTED: "Requested",
  PAID: "Paid",
};

/**
 * Seller: COD cash that delivery partners hand over. Of it, the seller keeps
 * its own share and pays the admin's share (commission + fees) when the
 * admin requests it.
 */
const CodCash = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await sellerCodCashApi.getSummary();
      setData(res.data?.result || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load COD cash");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const confirm = async (h) => {
    if (!window.confirm(`Confirm you received ${fmt(h.amount)} cash from ${h.rider?.name || "the delivery partner"}?`)) return;
    setBusy(h.handoverId);
    try {
      await sellerCodCashApi.confirmHandover(h.handoverId);
      toast.success("Cash receipt confirmed");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not confirm");
    } finally {
      setBusy(null);
    }
  };

  const dispute = async (h) => {
    const reason = window.prompt(`What is wrong with this ${fmt(h.amount)} handover? (admin will see this)`);
    if (reason == null) return;
    setBusy(h.handoverId);
    try {
      await sellerCodCashApi.disputeHandover(h.handoverId, reason);
      toast.success("Reported to admin");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not report");
    } finally {
      setBusy(null);
    }
  };

  const pay = async (request) => {
    setBusy(request.requestId);
    try {
      const res = await sellerCodCashApi.startPayment(request.requestId);
      const order = res.data?.result || {};
      if (order.alreadyPaid) {
        // An earlier checkout was paid but not confirmed at the time.
        toast.success(`Earlier payment of ${fmt(request.amount)} found and applied`);
        return;
      }
      const response = await openRazorpayCheckout({
        key: order.key,
        gatewayOrderId: order.gatewayOrderId,
        amountPaise: order.amountPaise,
        currency: order.currency,
        description: "COD admin share",
      });
      await sellerCodCashApi.verifyPayment(response);
      toast.success(`Paid ${fmt(request.amount)} to admin`);
    } catch (err) {
      if (err?.cancelled) toast.info("Payment cancelled");
      else toast.error(err?.response?.data?.message || err?.message || "Payment failed");
    } finally {
      setBusy(null);
      await load();
    }
  };

  const t = data?.totals || {};
  const toConfirm = data?.toConfirm || [];
  const open = data?.openRequest;

  return (
    <div className="space-y-6 pb-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900">COD Cash</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Delivery partners give you the cash of your COD orders. You keep your share; the admin&apos;s share
            (commission and fees) is paid when the admin requests it.
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "Loading…" : "Refresh"}
        </button>
      </div>

      {open && (
        <div className="rounded-2xl border border-orange-200 bg-orange-50 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase text-orange-700">Admin has requested payment</p>
            <p className="text-2xl font-black text-slate-900 mt-1">{fmt(open.amount)}</p>
            <p className="text-xs text-slate-600 mt-1">
              Requested {when(open.createdAt)}
              {open.note ? ` · ${open.note}` : ""}
            </p>
          </div>
          <button
            onClick={() => pay(open)}
            disabled={busy === open.requestId}
            className="rounded-xl bg-orange-600 px-6 py-3 text-sm font-bold text-white hover:bg-orange-700 disabled:opacity-50"
          >
            {busy === open.requestId ? "Processing…" : `Pay ${fmt(open.amount)}`}
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat label="Cash received" value={fmt(t.cashReceived)} hint={`${t.orderCount || 0} COD orders`} />
        <Stat label="Your share" value={fmt(t.sellerShare)} tone="emerald" hint="Yours to keep" />
        <Stat label="Admin share" value={fmt(t.adminShare)} tone="violet" hint={`Paid so far ${fmt(t.adminPaid)}`} />
        <Stat label="Due to admin" value={fmt(t.adminDue)} tone="orange" hint="Pay when admin requests" />
      </div>

      {data?.withRiders?.amount > 0 && (
        <p className="text-sm text-slate-600">
          Delivery partners still hold {fmt(data.withRiders.amount)} for {data.withRiders.orderCount} of your COD
          orders. It will appear below when they hand it over.
        </p>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="font-bold text-slate-900">Confirm cash from delivery partners</h2>
        {toConfirm.length === 0 ? (
          <p className="text-sm text-slate-500 mt-2">Nothing to confirm.</p>
        ) : (
          <div className="mt-3 space-y-3">
            {toConfirm.map((h) => (
              <div key={h.handoverId} className="rounded-xl border border-slate-100 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-slate-900">
                    {fmt(h.amount)} from {h.rider?.name || "delivery partner"}
                    {h.rider?.phone ? <span className="font-normal text-slate-500"> · {h.rider.phone}</span> : null}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    {h.orders.map((o) => `#${o.orderId} (${fmt(o.amount)})`).join(", ")} · {when(h.createdAt)}
                  </p>
                  {h.status === "DISPUTED" && (
                    <p className="text-xs text-red-600 mt-1">Reported to admin{h.disputeReason ? `: ${h.disputeReason}` : ""}</p>
                  )}
                </div>
                {h.status === "PENDING_SELLER" && (
                  <div className="flex gap-2 shrink-0">
                    <button
                      onClick={() => dispute(h)}
                      disabled={busy === h.handoverId}
                      className="rounded-xl border border-red-200 px-4 py-2 text-sm font-semibold text-red-600 hover:bg-red-50 disabled:opacity-50"
                    >
                      Not received
                    </button>
                    <button
                      onClick={() => confirm(h)}
                      disabled={busy === h.handoverId}
                      className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      Yes, received
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5 overflow-x-auto">
        <h2 className="font-bold text-slate-900">Order-wise account</h2>
        <p className="text-xs text-slate-500 mt-1">Cash received = order total minus the delivery partner&apos;s earning.</p>
        {(data?.orders || []).length === 0 ? (
          <p className="text-sm text-slate-500 mt-2">No COD cash received yet.</p>
        ) : (
          <table className="w-full text-sm mt-3 min-w-[640px]">
            <thead>
              <tr className="text-left text-xs uppercase text-slate-500 border-b">
                <th className="py-2">Order</th>
                <th className="py-2 text-right">Order total</th>
                <th className="py-2 text-right">Cash received</th>
                <th className="py-2 text-right">Your share</th>
                <th className="py-2 text-right">Admin share</th>
                <th className="py-2 text-right">Due to admin</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.orderId} className="border-b last:border-0">
                  <td className="py-2">
                    <p className="font-semibold text-slate-900">#{o.orderId}</p>
                    <p className="text-xs text-slate-500">{when(o.receivedAt)}</p>
                  </td>
                  <td className="py-2 text-right">{fmt(o.orderTotal)}</td>
                  <td className="py-2 text-right">{fmt(o.cashReceived)}</td>
                  <td className="py-2 text-right text-emerald-700">{fmt(o.sellerShare)}</td>
                  <td className="py-2 text-right text-violet-700">{fmt(o.adminShare)}</td>
                  <td className="py-2 text-right font-bold">{o.adminDue > 0 ? fmt(o.adminDue) : "✓ Paid"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {(data?.paidToAdmin || []).length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 overflow-x-auto">
          <h2 className="font-bold text-slate-900">Delivery partner paid the admin</h2>
          <p className="text-xs text-slate-500 mt-1">
            The cash of these orders went to the admin, not to you. Your share comes from the admin.
          </p>
          <table className="w-full text-sm mt-3">
            <thead>
              <tr className="text-left text-xs text-slate-500">
                <th className="py-2 pr-3">Order</th>
                <th className="py-2 pr-3">Paid to admin</th>
                <th className="py-2 pr-3">Your share</th>
                <th className="py-2">Your payout</th>
              </tr>
            </thead>
            <tbody>
              {data.paidToAdmin.map((o) => (
                <tr key={o.orderId} className="border-t border-slate-100">
                  <td className="py-2 pr-3">
                    <p className="font-semibold">#{o.orderId}</p>
                    <p className="text-xs text-slate-400">{when(o.deliveredAt)}</p>
                  </td>
                  <td className="py-2 pr-3">{fmt(o.paidToAdmin)}</td>
                  <td className="py-2 pr-3 font-semibold">{fmt(o.yourShare)}</td>
                  <td className="py-2">
                    {o.payoutStatus === "COMPLETED" ? (
                      <span className="text-emerald-600 font-semibold">Paid to you</span>
                    ) : (
                      <span className="text-amber-600 font-semibold">Pending from admin</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="font-bold text-slate-900">Payments to admin</h2>
        {(data?.requests || []).length === 0 ? (
          <p className="text-sm text-slate-500 mt-2">No requests yet.</p>
        ) : (
          <div className="mt-3 divide-y">
            {data.requests.map((r) => (
              <div key={r.requestId} className="py-2 flex justify-between text-sm">
                <span className="text-slate-600">
                  {when(r.createdAt)}
                  {r.note ? ` · ${r.note}` : ""}
                </span>
                <span className="font-semibold text-slate-900">
                  {fmt(r.amount)} · {STATUS_LABEL[r.status] || r.status}
                  {r.paidVia === "offline" ? " (recorded by admin)" : ""}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="font-bold text-slate-900">Cash received history</h2>
        {(data?.history || []).length === 0 ? (
          <p className="text-sm text-slate-500 mt-2">Nothing yet.</p>
        ) : (
          <div className="mt-3 divide-y">
            {data.history.map((h) => (
              <div key={h.handoverId} className="py-2 flex justify-between text-sm">
                <span className="text-slate-600">
                  {h.rider?.name || "Delivery partner"} · {h.orders.length} order(s) · {when(h.confirmedAt || h.createdAt)}
                </span>
                <span className="font-semibold text-slate-900">
                  {fmt(h.amount)} · {STATUS_LABEL[h.status] || h.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

export default CodCash;
