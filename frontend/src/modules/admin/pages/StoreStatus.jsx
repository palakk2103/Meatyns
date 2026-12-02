import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { RefreshCw, Search, CalendarX2 } from "lucide-react";
import { adminApi } from "../services/adminApi";
import { describeStoreStatus, formatHours, storeStatusBadge } from "@shared/utils/storeStatus";
import { cn } from "@/lib/utils";

/*
 * Admin: every store's open/closed state right now, today's hours, weekly
 * schedule and upcoming holidays. "Closed today" lists stores on holiday or
 * weekly off today.
 */

const DAY_SHORT = { Monday: "Mon", Tuesday: "Tue", Wednesday: "Wed", Thursday: "Thu", Friday: "Fri", Saturday: "Sat", Sunday: "Sun" };

const formatDate = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function weeklySummary(storeHours) {
  if (!storeHours?.enabled || !Array.isArray(storeHours.schedule) || !storeHours.schedule.length) {
    return "No fixed hours (seller switches online/offline)";
  }
  const off = storeHours.schedule.filter((d) => d.isOpen === false).map((d) => DAY_SHORT[d.day] || d.day);
  const open = storeHours.schedule.filter((d) => d.isOpen !== false);
  const hourSets = [...new Set(open.map((d) => formatHours(d)))];
  const hours = hourSets.length === 1 ? hourSets[0] : "Varies by day";
  return off.length ? `${hours} · Closed ${off.join(", ")}` : `${hours} · Every day`;
}

const StoreStatus = () => {
  const [sellers, setSellers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all"); // all | closedNow | closedToday | holidays
  const [search, setSearch] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const res = await adminApi.getActiveSellers({ limit: 100, page: 1 });
      const result = res.data?.result || res.data?.results || {};
      setSellers(Array.isArray(result.items) ? result.items : Array.isArray(result) ? result : []);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load stores");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const closedToday = (s) => ["holiday", "day_off", "admin_closed"].includes(s.storeStatus?.reason);
  const counts = useMemo(
    () => ({
      all: sellers.length,
      closedNow: sellers.filter((s) => s.storeStatus && !s.storeStatus.isOpen).length,
      closedToday: sellers.filter(closedToday).length,
      holidays: sellers.filter((s) => (s.holidays || []).length > 0).length,
    }),
    [sellers],
  );

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return sellers.filter((s) => {
      if (filter === "closedNow" && s.storeStatus?.isOpen !== false) return false;
      if (filter === "closedToday" && !closedToday(s)) return false;
      if (filter === "holidays" && !(s.holidays || []).length) return false;
      return !term || `${s.shopName} ${s.name} ${s.cityName}`.toLowerCase().includes(term);
    });
  }, [sellers, filter, search]);

  return (
    <div className="space-y-5 pb-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">Store Timing & Holidays</h1>
          <p className="text-sm text-slate-500 mt-1">Which stores are open now, their hours and the days they are closed.</p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-semibold"
        >
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search store or city"
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:border-primary"
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {[
            ["all", `All (${counts.all})`],
            ["closedNow", `Closed now (${counts.closedNow})`],
            ["closedToday", `Closed today (${counts.closedToday})`],
            ["holidays", `Upcoming holidays (${counts.holidays})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                "px-3 py-2 rounded-xl text-xs font-bold border whitespace-nowrap",
                filter === key ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && !sellers.length ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-20 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[820px]">
              <thead className="bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="text-left font-semibold px-4 py-2">Store</th>
                  <th className="text-left font-semibold px-4 py-2">Now</th>
                  <th className="text-left font-semibold px-4 py-2">Today</th>
                  <th className="text-left font-semibold px-4 py-2">Weekly hours</th>
                  <th className="text-left font-semibold px-4 py-2">Upcoming holidays</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((s) => {
                  const badge = storeStatusBadge(s.storeStatus);
                  const text = describeStoreStatus(s.storeStatus);
                  return (
                    <tr key={s.id || s._id} className="border-t border-slate-100 align-top">
                      <td className="px-4 py-3">
                        <Link to={`/admin/sellers/active/${s.id || s._id}`} className="font-bold text-slate-900 hover:underline">
                          {s.shopName || s.name}
                        </Link>
                        <p className="text-xs text-slate-500">{s.cityName || "—"}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            "inline-flex rounded-full px-2 py-0.5 text-[11px] font-bold",
                            badge.tone === "open" ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800",
                          )}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 max-w-[220px]">
                        {s.storeStatus?.holiday ? (
                          <span className="text-rose-700 font-semibold">
                            Holiday{s.storeStatus.holiday.reason ? `: ${s.storeStatus.holiday.reason}` : ""}
                          </span>
                        ) : (
                          formatHours(s.storeStatus?.todayHours) || (s.storeStatus?.reason === "day_off" ? "Weekly off" : "—")
                        )}
                        {text && !text.isOpen && text.detail && !s.storeStatus?.holiday && (
                          <p className="text-slate-400">{text.detail}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600">{weeklySummary(s.storeHours)}</td>
                      <td className="px-4 py-3 text-xs">
                        {(s.holidays || []).length === 0 ? (
                          <span className="text-slate-400">None</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {s.holidays.slice(0, 4).map((h) => (
                              <li key={h.date} className="flex items-center gap-1 text-slate-700">
                                <CalendarX2 size={12} className="text-rose-500" />
                                <span className="font-semibold">{formatDate(h.date)}</span>
                                {h.reason && <span className="text-slate-500">– {h.reason}</span>}
                              </li>
                            ))}
                            {s.holidays.length > 4 && <li className="text-slate-400">+{s.holidays.length - 4} more</li>}
                          </ul>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {visible.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-slate-500">
                      No stores match.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

export default StoreStatus;
