import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarX2, Plus, Trash2 } from "lucide-react";
import Card from "@shared/components/ui/Card";
import { sellerApi } from "../services/sellerApi";

const IST_SHIFT_MS = 5.5 * 60 * 60 * 1000;
const istToday = () => new Date(Date.now() + IST_SHIFT_MS).toISOString().slice(0, 10);

const formatDate = (d) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * Specific dates the store is closed (festival, family function...). The store
 * is closed the whole day; customers see "Store closed today" and admin sees
 * it in the stores list. Every change is saved straight away.
 */
const HolidayManager = ({ onChange }) => {
  const [holidays, setHolidays] = useState([]);
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await sellerApi.getProfile();
        const today = istToday();
        const list = res.data?.result?.holidays || [];
        setHolidays(list.filter((h) => h.date >= today));
      } catch {
        // shown as empty
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const save = async (next, successText) => {
    setSaving(true);
    try {
      const res = await sellerApi.updateHolidays(next.map(({ date: d, reason: r }) => ({ date: d, reason: r })));
      setHolidays(res.data?.result?.holidays || next);
      onChange?.(res.data?.result?.storeStatus || null);
      toast.success(successText);
      return true;
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save holidays");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const add = async (e) => {
    e.preventDefault();
    if (!date) {
      toast.error("Pick a date");
      return;
    }
    if (date < istToday()) {
      toast.error("Pick today or a future date");
      return;
    }
    const next = [...holidays.filter((h) => h.date !== date), { date, reason: reason.trim() }].sort((a, b) =>
      a.date.localeCompare(b.date),
    );
    if (await save(next, `Store will be closed on ${formatDate(date)}`)) {
      setDate("");
      setReason("");
    }
  };

  const remove = (d) => save(holidays.filter((h) => h.date !== d), `Holiday on ${formatDate(d)} removed`);

  return (
    <Card className="p-6 border border-slate-200/80 shadow-sm bg-white rounded-2xl">
      <div className="pb-5 border-b border-slate-100">
        <div className="flex items-center gap-2">
          <CalendarX2 className="w-5 h-5 text-primary" />
          <h2 className="text-lg font-bold text-slate-900">Holidays (store closed all day)</h2>
        </div>
        <p className="text-slate-500 text-xs mt-1">
          Add the dates your shop will stay closed. Customers can still see your products, but can’t order on
          these days. Admin can see them too.
        </p>
      </div>

      <form onSubmit={add} className="mt-5 flex flex-col sm:flex-row gap-3 sm:items-end">
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600">
          Date
          <input
            type="date"
            value={date}
            min={istToday()}
            onChange={(e) => setDate(e.target.value)}
            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 font-semibold focus:outline-none focus:border-primary"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600 flex-1">
          Reason (optional)
          <input
            type="text"
            value={reason}
            maxLength={120}
            placeholder="e.g. Diwali"
            onChange={(e) => setReason(e.target.value)}
            className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-900 focus:outline-none focus:border-primary"
          />
        </label>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-white text-sm font-bold shadow-sm hover:bg-primary/90 disabled:opacity-60"
        >
          <Plus size={16} /> Add holiday
        </button>
      </form>

      <div className="mt-5">
        {loading ? (
          <div className="h-12 rounded-xl bg-slate-100 animate-pulse" />
        ) : holidays.length === 0 ? (
          <p className="text-sm text-slate-500">No upcoming holidays.</p>
        ) : (
          <ul className="space-y-2">
            {holidays.map((h) => (
              <li
                key={h.date}
                className="flex items-center justify-between gap-3 rounded-xl border border-rose-100 bg-rose-50/40 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900">
                    {formatDate(h.date)}
                    {h.date === istToday() && (
                      <span className="ml-2 text-[10px] font-black uppercase text-rose-600">Today</span>
                    )}
                  </p>
                  {h.reason && <p className="text-xs text-slate-500 truncate">{h.reason}</p>}
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => remove(h.date)}
                  className="p-2 rounded-lg text-rose-600 hover:bg-rose-100 disabled:opacity-50"
                  aria-label={`Remove holiday on ${formatDate(h.date)}`}
                >
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
};

export default HolidayManager;
