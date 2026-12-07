import React, { useEffect, useState } from "react";
import { Banknote, CreditCard, Save, History, Scale } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * One city's cash-on-delivery rules: COD on/off and the maximum weight (kg)
 * of a COD order. Used by the admin page (all cities) and the seller page
 * (the seller's own city).
 *
 * props: city (from /payment-config), onSave({ codEnabled, codMaxKg }) -> Promise
 */
const CityCodRulesCard = ({ city, onSave }) => {
  const [codEnabled, setCodEnabled] = useState(city.codEnabled);
  const [maxKg, setMaxKg] = useState(city.codMaxKg ?? "");
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    setCodEnabled(city.codEnabled);
    setMaxKg(city.codMaxKg ?? "");
  }, [city.codEnabled, city.codMaxKg]);

  const parsedKg = maxKg === "" ? null : Number(maxKg);
  const kgInvalid = parsedKg != null && (!Number.isFinite(parsedKg) || parsedKg < 0 || parsedKg > 1000);
  const normalizedKg = parsedKg && parsedKg > 0 ? parsedKg : null;
  const dirty = codEnabled !== city.codEnabled || (codEnabled && normalizedKg !== (city.codMaxKg ?? null));

  const save = async () => {
    const rule = !codEnabled
      ? `Customers in ${city.label} will see ONLY online payment on new orders. Continue?`
      : normalizedKg
        ? `Customers in ${city.label} can use Cash on Delivery for orders up to ${normalizedKg} kg. Heavier orders must be paid online. Continue?`
        : `Customers in ${city.label} can use Cash on Delivery with no weight limit. Continue?`;
    const msg = city.thirdParty
      ? `Third-party delivery is ON in ${city.label}, so customers will see only online payment for now. This rule will apply when the city is back on own delivery. Save?`
      : rule;
    if (!window.confirm(msg)) return;
    setSaving(true);
    try {
      await onSave({ codEnabled, codMaxKg: codEnabled ? normalizedKg : city.codMaxKg ?? null });
    } finally {
      setSaving(false);
    }
  };

  const Option = ({ value, icon: Icon, title, text }) => (
    <button
      type="button"
      onClick={() => setCodEnabled(value)}
      className={cn(
        "flex-1 min-w-[200px] text-left rounded-xl border-2 p-3 transition",
        codEnabled === value ? "border-primary bg-primary/5" : "border-slate-200 hover:border-slate-300",
      )}
    >
      <div className="flex items-center gap-2 font-bold text-slate-900">
        <Icon size={16} /> {title}
      </div>
      <p className="text-xs text-slate-500 mt-1">{text}</p>
    </button>
  );

  const onlineOnlyNow = city.thirdParty || !city.codEnabled;
  const statusText = onlineOnlyNow
    ? "Now: Online only"
    : city.codMaxKg
      ? `Now: COD up to ${city.codMaxKg} kg`
      : "Now: COD + Online";

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-lg font-black text-slate-900 capitalize">{city.label}</h3>
        {city.storeCount != null && (
          <span className="text-xs text-slate-500">
            {city.storeCount} store{city.storeCount === 1 ? "" : "s"}
          </span>
        )}
        <span
          className={cn(
            "ml-auto rounded-full px-2.5 py-0.5 text-[11px] font-bold",
            onlineOnlyNow ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800",
          )}
        >
          {statusText}
        </span>
      </div>

      {city.thirdParty && (
        <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Third-party delivery is ON in this city, so Cash on Delivery is turned off and customers see only online
          payment. The rule below applies again when the city is back on own delivery.
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-3">
        <Option value={true} icon={Banknote} title="COD + Online" text="Customers can pay cash on delivery or online." />
        <Option value={false} icon={CreditCard} title="Online only" text="Cash on Delivery is hidden; customers must pay online." />
      </div>

      {codEnabled && (
        <label className="mt-3 block text-xs font-semibold text-slate-600">
          <span className="flex items-center gap-1.5">
            <Scale size={13} /> Maximum weight for a COD order (kg)
          </span>
          <input
            type="number"
            min="0"
            max="1000"
            step="0.1"
            value={maxKg}
            onChange={(e) => setMaxKg(e.target.value)}
            placeholder="No limit"
            className={cn(
              "mt-1 w-full sm:w-48 rounded-lg border px-2 py-1.5 text-sm",
              kgInvalid ? "border-red-400" : "border-slate-200",
            )}
          />
          <span className="mt-1 block font-normal text-slate-500">
            Leave empty or 0 for no limit. Orders heavier than this can only be paid online.
          </span>
        </label>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {city.updatedBy && (
          <span className="text-[11px] text-slate-500">
            Last changed by {city.updatedBy.name || city.updatedBy.role} ({city.updatedBy.role})
            {city.updatedAt ? ` · ${new Date(city.updatedAt).toLocaleString()}` : ""}
          </span>
        )}
        {city.history?.length > 0 && (
          <button
            type="button"
            onClick={() => setShowHistory((s) => !s)}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800"
          >
            <History size={12} /> {showHistory ? "Hide" : "History"}
          </button>
        )}
        <button
          type="button"
          onClick={save}
          disabled={!dirty || saving || kgInvalid}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
        >
          <Save size={13} /> {saving ? "Saving…" : "Save"}
        </button>
      </div>

      {showHistory && (
        <ul className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-600">
          {city.history.map((h, i) => (
            <li key={i}>
              {new Date(h.at).toLocaleString()} —{" "}
              {h.codEnabled === false ? "Online only" : h.codMaxKg ? `COD up to ${h.codMaxKg} kg` : "COD, no limit"} by{" "}
              {h.byName || h.byRole} ({h.byRole})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default CityCodRulesCard;
