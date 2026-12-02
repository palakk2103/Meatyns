import React, { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw, ShoppingBag, Package, IndianRupee, Store } from "lucide-react";
import { cn } from "@/lib/utils";

/*
 * App (online) sales: which item / variant sold how much, for one day or a
 * date range. Used by the seller panel (own store) and the admin panel (all
 * stores combined, or one store). Offline counter sales are not included.
 *
 * props:
 *   fetchReport(params) -> axios promise; params: { date } or { from, to } (+ sellerId for admin)
 *   sellers            -> admin only: [{ _id, shopName, city }] for the store picker
 */

const IST_SHIFT_MS = 5.5 * 60 * 60 * 1000;
const istToday = () => new Date(Date.now() + IST_SHIFT_MS).toISOString().slice(0, 10);
const shiftDay = (d, n) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const prettyDate = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
const rupees = (n) =>
  `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 })}`;
const qty = (n) => (Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });

const Stat = ({ icon: Icon, label, value }) => (
  <div className="rounded-2xl border border-slate-200 bg-white p-4">
    <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
      <Icon size={15} /> {label}
    </div>
    <p className="mt-1 text-2xl font-black text-slate-900 tabular-nums">{value}</p>
  </div>
);

const SalesReportView = ({ fetchReport, sellers = null }) => {
  const isAdmin = Array.isArray(sellers);
  const today = istToday();
  const [mode, setMode] = useState("day"); // day | range
  const [date, setDate] = useState(today);
  const [from, setFrom] = useState(shiftDay(today, -6));
  const [to, setTo] = useState(today);
  const [sellerId, setSellerId] = useState("all");
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = mode === "day" ? { date } : { from, to };
      if (isAdmin && sellerId !== "all") params.sellerId = sellerId;
      const res = await fetchReport(params);
      setReport(res.data?.result || null);
    } catch (err) {
      setError(err?.response?.data?.message || "Could not load the sales report");
      setReport(null);
    } finally {
      setLoading(false);
    }
  }, [fetchReport, mode, date, from, to, sellerId, isAdmin]);

  useEffect(() => {
    load();
  }, [load]);

  const periodLabel =
    mode === "day"
      ? date === today
        ? `Today (${prettyDate(date)})`
        : prettyDate(date)
      : `${prettyDate(from)} – ${prettyDate(to)}`;
  const storeLabel =
    isAdmin && sellerId !== "all"
      ? sellers.find((s) => String(s._id) === String(sellerId))?.shopName || "Store"
      : isAdmin
        ? "All stores (combined)"
        : null;

  return (
    <div className="space-y-5">
      {/* Controls */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 flex flex-col lg:flex-row lg:items-end gap-4">
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1 w-fit">
          {[
            ["day", "One day"],
            ["range", "Date range"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setMode(key)}
              className={cn(
                "px-3 py-1.5 rounded-lg text-xs font-bold",
                mode === key ? "bg-white text-slate-900 shadow-sm" : "text-slate-500",
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "day" ? (
          <div className="flex items-end gap-2">
            <button
              type="button"
              onClick={() => setDate((d) => shiftDay(d, -1))}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50"
              aria-label="Previous day"
            >
              <ChevronLeft size={16} />
            </button>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
              Date
              <input
                type="date"
                value={date}
                max={today}
                onChange={(e) => e.target.value && setDate(e.target.value)}
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-semibold"
              />
            </label>
            <button
              type="button"
              onClick={() => setDate((d) => (d < today ? shiftDay(d, 1) : d))}
              disabled={date >= today}
              className="p-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40"
              aria-label="Next day"
            >
              <ChevronRight size={16} />
            </button>
            {date !== today && (
              <button
                type="button"
                onClick={() => setDate(today)}
                className="px-3 py-2 rounded-lg border border-slate-200 text-xs font-bold hover:bg-slate-50"
              >
                Today
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-end gap-2">
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
              From
              <input
                type="date"
                value={from}
                max={to}
                onChange={(e) => e.target.value && setFrom(e.target.value)}
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-semibold"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
              To
              <input
                type="date"
                value={to}
                min={from}
                max={today}
                onChange={(e) => e.target.value && setTo(e.target.value)}
                className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-semibold"
              />
            </label>
          </div>
        )}

        {isAdmin && (
          <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600 lg:min-w-[240px]">
            Store
            <select
              value={sellerId}
              onChange={(e) => setSellerId(e.target.value)}
              className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-semibold bg-white"
            >
              <option value="all">All stores (combined)</option>
              {sellers.map((s) => (
                <option key={s._id} value={s._id}>
                  {s.shopName || s.name}
                  {s.city ? ` – ${s.city}` : ""}
                </option>
              ))}
            </select>
          </label>
        )}

        <button
          type="button"
          onClick={load}
          className="lg:ml-auto inline-flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-slate-200 text-sm font-semibold hover:bg-slate-50"
        >
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      <p className="text-sm text-slate-600">
        <span className="font-bold text-slate-900">{periodLabel}</span>
        {storeLabel && <span> · {storeLabel}</span>}
        <span className="text-slate-400"> · App orders only (offline counter sales not included)</span>
      </p>

      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>}

      {report && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Stat icon={ShoppingBag} label="Orders" value={report.totals.orders} />
            <Stat icon={Package} label="Units sold" value={qty(report.totals.quantity)} />
            <Stat icon={IndianRupee} label="Sales" value={rupees(report.totals.amount)} />
          </div>

          {isAdmin && sellerId === "all" && report.bySeller?.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-2">
                <Store size={16} className="text-slate-500" />
                <h3 className="font-bold text-slate-900 text-sm">Store-wise</h3>
                <span className="text-xs text-slate-400">Click a store to see its items</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="text-left font-semibold px-4 py-2">Store</th>
                      <th className="text-left font-semibold px-4 py-2">City</th>
                      <th className="text-right font-semibold px-4 py-2">Orders</th>
                      <th className="text-right font-semibold px-4 py-2">Units</th>
                      <th className="text-right font-semibold px-4 py-2">Sales</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.bySeller.map((s) => (
                      <tr
                        key={s.sellerId}
                        onClick={() => setSellerId(s.sellerId)}
                        className="border-t border-slate-100 hover:bg-amber-50/50 cursor-pointer"
                      >
                        <td className="px-4 py-2 font-semibold text-slate-900">{s.shopName}</td>
                        <td className="px-4 py-2 text-slate-500">{s.city || "—"}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{s.orders}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{qty(s.quantity)}</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold">{rupees(s.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100">
              <h3 className="font-bold text-slate-900 text-sm">Item-wise sales</h3>
            </div>
            {report.items.length === 0 ? (
              <p className="px-4 py-8 text-center text-sm text-slate-500">No app sales in this period.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="text-left font-semibold px-4 py-2">Item</th>
                      <th className="text-left font-semibold px-4 py-2">Variant</th>
                      <th className="text-right font-semibold px-4 py-2">Quantity</th>
                      <th className="text-right font-semibold px-4 py-2">Orders</th>
                      <th className="text-right font-semibold px-4 py-2">Sales</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.items.map((it, i) => (
                      <tr key={`${it.name}-${it.variantName}-${it.unit}-${i}`} className="border-t border-slate-100">
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-2">
                            {it.image ? (
                              <img src={it.image} alt="" className="w-8 h-8 rounded-lg object-cover bg-slate-100" />
                            ) : null}
                            <span className="font-semibold text-slate-900">{it.name}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2 text-slate-600">{it.variantName || "—"}</td>
                        <td className="px-4 py-2 text-right tabular-nums font-semibold">
                          {qty(it.quantity)}
                          {it.unit && <span className="text-xs font-normal text-slate-400"> × {it.unit}</span>}
                        </td>
                        <td className="px-4 py-2 text-right tabular-nums">{it.orders}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{rupees(it.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {mode === "range" && report.days?.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-100">
                <h3 className="font-bold text-slate-900 text-sm">Day by day</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      <th className="text-left font-semibold px-4 py-2">Date</th>
                      <th className="text-right font-semibold px-4 py-2">Orders</th>
                      <th className="text-right font-semibold px-4 py-2">Units</th>
                      <th className="text-right font-semibold px-4 py-2">Sales</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.days.map((d) => (
                      <tr
                        key={d.date}
                        onClick={() => {
                          setMode("day");
                          setDate(d.date);
                        }}
                        className="border-t border-slate-100 hover:bg-amber-50/50 cursor-pointer"
                      >
                        <td className="px-4 py-2 font-semibold text-slate-900">{prettyDate(d.date)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{d.orders}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{qty(d.quantity)}</td>
                        <td className="px-4 py-2 text-right tabular-nums">{rupees(d.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default SalesReportView;
