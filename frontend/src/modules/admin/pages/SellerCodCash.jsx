import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, X, AlertTriangle } from "lucide-react";
import { adminCodCashApi } from "../services/api/codCashApi";

const RUPEE = "₹";
const fmt = (n) => `${RUPEE}${Number(n || 0).toLocaleString("en-IN")}`;
const when = (d) => (d ? new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—");

const Stat = ({ label, value, className = "" }) => (
  <div className={`rounded-2xl border border-slate-200 bg-white p-4 ${className}`}>
    <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
    <p className="text-2xl font-black text-slate-900 mt-1">{value}</p>
  </div>
);

/** Outlet detail: order-wise account, handovers and payment requests. */
const SellerDetail = ({ sellerId, onClose }) => {
  const [data, setData] = useState(null);
  useEffect(() => {
    adminCodCashApi
      .getSeller(sellerId)
      .then((res) => setData(res.data?.result || null))
      .catch((err) => toast.error(err?.response?.data?.message || "Could not load outlet"));
  }, [sellerId]);

  const t = data?.totals || {};
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex justify-end" onClick={onClose}>
      <div className="w-full max-w-3xl h-full bg-slate-50 overflow-y-auto p-6 space-y-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-xl font-black text-slate-900">{data?.seller?.name || "Outlet"}</h2>
            <p className="text-sm text-slate-500">{[data?.seller?.phone, data?.seller?.address].filter(Boolean).join(" · ")}</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-slate-200" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {!data ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <Stat label="Cash received" value={fmt(t.cashReceived)} />
              <Stat label="Seller share" value={fmt(t.sellerShare)} />
              <Stat label="Admin share" value={fmt(t.adminShare)} />
              <Stat label="Due to admin" value={fmt(t.adminDue)} />
            </div>

            <section className="rounded-2xl border border-slate-200 bg-white p-4 overflow-x-auto">
              <h3 className="font-bold text-slate-900 mb-2">Orders</h3>
              <table className="w-full text-sm min-w-[600px]">
                <thead>
                  <tr className="text-left text-xs uppercase text-slate-500 border-b">
                    <th className="py-2">Order</th>
                    <th className="py-2 text-right">Total</th>
                    <th className="py-2 text-right">Cash</th>
                    <th className="py-2 text-right">Seller</th>
                    <th className="py-2 text-right">Admin</th>
                    <th className="py-2 text-right">Due</th>
                  </tr>
                </thead>
                <tbody>
                  {data.orders.map((o) => (
                    <tr key={o.orderId} className="border-b last:border-0">
                      <td className="py-2 font-semibold">#{o.orderId}</td>
                      <td className="py-2 text-right">{fmt(o.orderTotal)}</td>
                      <td className="py-2 text-right">{fmt(o.cashReceived)}</td>
                      <td className="py-2 text-right">{fmt(o.sellerShare)}</td>
                      <td className="py-2 text-right">{fmt(o.adminShare)}</td>
                      <td className="py-2 text-right font-bold">{o.adminDue > 0 ? fmt(o.adminDue) : "✓"}</td>
                    </tr>
                  ))}
                  {data.orders.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-3 text-slate-500">No COD cash with this outlet yet.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="font-bold text-slate-900 mb-2">Cash from delivery partners</h3>
              {[...data.toConfirm, ...data.history].map((h) => (
                <div key={h.handoverId} className="py-2 border-b last:border-0 flex justify-between text-sm">
                  <span className="text-slate-600">
                    {h.rider?.name || "Rider"} · {h.orders.length} order(s) · {when(h.confirmedAt || h.createdAt)}
                  </span>
                  <span className="font-semibold">
                    {fmt(h.amount)} · {h.status}
                  </span>
                </div>
              ))}
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="font-bold text-slate-900 mb-2">Payment requests</h3>
              {data.requests.map((r) => (
                <div key={r.requestId} className="py-2 border-b last:border-0 flex justify-between text-sm">
                  <span className="text-slate-600">
                    {when(r.createdAt)}
                    {r.note ? ` · ${r.note}` : ""}
                  </span>
                  <span className="font-semibold">
                    {fmt(r.amount)} · {r.status}
                    {r.paidVia ? ` (${r.paidVia})` : ""}
                  </span>
                </div>
              ))}
              {data.requests.length === 0 && <p className="text-sm text-slate-500">None yet.</p>}
            </section>
          </>
        )}
      </div>
    </div>
  );
};

/**
 * Admin: COD cash now goes rider -> outlet. Per outlet: cash still with
 * riders, waiting for the outlet to confirm, held by the outlet, and the
 * admin share it owes. Request it; the outlet pays online, or mark it paid.
 */
const SellerCodCash = () => {
  const [data, setData] = useState(null);
  const [disputes, setDisputes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(null);
  const [detail, setDetail] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, ds] = await Promise.all([adminCodCashApi.getSellers(), adminCodCashApi.getDisputes()]);
      setData(ov.data?.result || null);
      setDisputes(ds.data?.results || ds.data?.result || []); // arrays come back as `results`
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load COD cash");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      await fn();
      toast.success(success);
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  const request = (row) => {
    const amountText = window.prompt(`Amount to request from ${row.sellerName} (due ${fmt(row.adminDue)}):`, String(row.adminDue));
    if (amountText == null) return;
    const note = window.prompt("Note for the outlet (optional):", "") ?? "";
    act(`req-${row.sellerId}`, () => adminCodCashApi.requestPayment(row.sellerId, { amount: Number(amountText), note }), "Payment requested");
  };

  const markPaid = (row) => {
    if (!window.confirm(`Mark ${fmt(row.openRequest.amount)} from ${row.sellerName} as received outside the app (bank transfer / cash)?`)) return;
    act(`paid-${row.sellerId}`, () => adminCodCashApi.markPaid(row.openRequest.requestId), "Marked as paid");
  };

  const cancel = (row) => {
    if (!window.confirm(`Cancel the ${fmt(row.openRequest.amount)} request to ${row.sellerName}?`)) return;
    act(`cancel-${row.sellerId}`, () => adminCodCashApi.cancelRequest(row.openRequest.requestId), "Request cancelled");
  };

  const resolve = (d, decision) => {
    const text =
      decision === "SELLER_RECEIVED"
        ? `Confirm ${d.seller?.name} DID receive ${fmt(d.amount)}? It moves to the outlet's account.`
        : `Confirm the ${fmt(d.amount)} is still with ${d.rider?.name}? The rider will have to hand it over again.`;
    if (!window.confirm(text)) return;
    const note = window.prompt("Note (optional):", "") ?? "";
    act(`dispute-${d.handoverId}`, () => adminCodCashApi.resolveDispute(d.handoverId, { decision, note }), "Dispute resolved");
  };

  const t = data?.totals || {};
  const items = data?.items || [];

  return (
    <div className="space-y-6 pb-10">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-black text-slate-900">Outlet COD Cash</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-3xl">
            Delivery partners give COD cash to the outlet of the order. The outlet keeps its share and owes the admin
            share (commission + fees). Request it here; the outlet pays online, or mark it paid if it paid you another way.
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <Stat label="With riders" value={fmt(t.withRiders)} />
        <Stat label="Waiting outlet confirm" value={fmt(t.awaitingConfirmation)} />
        <Stat label="Cash with outlets" value={fmt(t.cashWithSeller)} />
        <Stat label="Admin share paid" value={fmt(t.adminPaid)} />
        <Stat label="Due from outlets" value={fmt(t.adminDue)} className="border-orange-200 bg-orange-50" />
      </div>

      {disputes.length > 0 && (
        <section className="rounded-2xl border border-red-200 bg-red-50 p-5">
          <h2 className="font-bold text-red-800 flex items-center gap-2">
            <AlertTriangle size={18} /> Disputes ({disputes.length})
          </h2>
          <div className="mt-3 space-y-3">
            {disputes.map((d) => (
              <div key={d.handoverId} className="rounded-xl bg-white border border-red-100 p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="text-sm">
                  <p className="font-bold text-slate-900">
                    {d.rider?.name} says they gave {fmt(d.amount)} to {d.seller?.name}
                  </p>
                  <p className="text-slate-600 mt-1">
                    Outlet: &ldquo;{d.disputeReason || "not received"}&rdquo; · {d.orders.map((o) => `#${o.orderId}`).join(", ")} · {when(d.createdAt)}
                  </p>
                  {d.rider?.phone && <p className="text-xs text-slate-500 mt-1">Rider {d.rider.phone}</p>}
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    disabled={busy === `dispute-${d.handoverId}`}
                    onClick={() => resolve(d, "WITH_RIDER")}
                    className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Still with rider
                  </button>
                  <button
                    disabled={busy === `dispute-${d.handoverId}`}
                    onClick={() => resolve(d, "SELLER_RECEIVED")}
                    className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Outlet received it
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="rounded-2xl border border-slate-200 bg-white p-5 overflow-x-auto">
        <table className="w-full text-sm min-w-[980px]">
          <thead>
            <tr className="text-left text-xs uppercase text-slate-500 border-b">
              <th className="py-2">Outlet</th>
              <th className="py-2 text-right">With riders</th>
              <th className="py-2 text-right">Waiting confirm</th>
              <th className="py-2 text-right">Cash with outlet</th>
              <th className="py-2 text-right">Admin share</th>
              <th className="py-2 text-right">Paid</th>
              <th className="py-2 text-right">Due</th>
              <th className="py-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {items.map((row) => (
              <tr key={row.sellerId} className="border-b last:border-0 align-top">
                <td className="py-3">
                  <button onClick={() => setDetail(row.sellerId)} className="font-bold text-slate-900 hover:underline text-left">
                    {row.sellerName}
                  </button>
                  <p className="text-xs text-slate-500">{[row.city, row.phone].filter(Boolean).join(" · ")}</p>
                </td>
                <td className="py-3 text-right">{fmt(row.withRiders)}</td>
                <td className="py-3 text-right">
                  {fmt(row.awaitingConfirmation)}
                  {row.disputed > 0 && <p className="text-xs text-red-600">{fmt(row.disputed)} disputed</p>}
                </td>
                <td className="py-3 text-right">{fmt(row.cashWithSeller)}</td>
                <td className="py-3 text-right">{fmt(row.adminShare)}</td>
                <td className="py-3 text-right">{fmt(row.adminPaid)}</td>
                <td className="py-3 text-right font-black">{fmt(row.adminDue)}</td>
                <td className="py-3 text-right">
                  {row.openRequest ? (
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-orange-700">Requested {fmt(row.openRequest.amount)}</p>
                      <div className="flex justify-end gap-2">
                        <button
                          disabled={!!busy}
                          onClick={() => cancel(row)}
                          className="text-xs font-semibold text-slate-500 hover:underline disabled:opacity-50"
                        >
                          Cancel
                        </button>
                        <button
                          disabled={!!busy}
                          onClick={() => markPaid(row)}
                          className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50"
                        >
                          Mark paid
                        </button>
                      </div>
                    </div>
                  ) : row.adminDue > 0 ? (
                    <button
                      disabled={!!busy}
                      onClick={() => request(row)}
                      className="rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                    >
                      Request payment
                    </button>
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={8} className="py-6 text-center text-slate-500">
                  {loading ? "Loading…" : "No COD cash yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {detail && <SellerDetail sellerId={detail} onClose={() => setDetail(null)} />}
    </div>
  );
};

export default SellerCodCash;
