import React, { useEffect, useState } from "react";
import { Truck, Bike, Save, History, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * One city's delivery method: our own delivery team, or a third-party
 * provider (Delhivery). Used by the admin page (all cities) and the seller
 * page (the seller's own city).
 *
 * props: city (from /delivery-config), providers, onSave({ mode, provider, vehicleMode }) -> Promise
 */
const CityDeliveryMethodCard = ({ city, providers = [], onSave }) => {
  const [mode, setMode] = useState(city.mode);
  const [provider, setProvider] = useState(city.provider || providers[0]?.key || "delhivery");
  const [vehicleMode, setVehicleMode] = useState(city.vehicleMode || providers[0]?.defaultVehicleMode || "2-wheeler");
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    setMode(city.mode);
    if (city.provider) setProvider(city.provider);
    if (city.vehicleMode) setVehicleMode(city.vehicleMode);
  }, [city.mode, city.provider, city.vehicleMode]);

  const p = providers.find((x) => x.key === provider) || providers[0];
  const providerReady = Boolean(p?.configured && !p?.productionLocked);
  const dirty =
    mode !== city.mode ||
    (mode === "THIRD_PARTY" && (provider !== (city.provider || "") || vehicleMode !== (city.vehicleMode || "")));

  const save = async () => {
    const leavingThirdParty = city.mode === "THIRD_PARTY" && mode === "OWN";
    const msg =
      mode === "THIRD_PARTY"
        ? `All NEW orders from ${city.label} will be delivered by ${p?.label || provider}. Our delivery partners will not get them. Cash on Delivery will be turned off for customers in this city (online payment only). Continue?`
        : `All NEW orders from ${city.label} will go to our own delivery partners${leavingThirdParty ? " (orders already sent to the partner company stay with them)" : ""}. Continue?`;
    if (!window.confirm(msg)) return;
    setSaving(true);
    try {
      await onSave({ mode, provider: mode === "THIRD_PARTY" ? provider : undefined, vehicleMode: mode === "THIRD_PARTY" ? vehicleMode : undefined });
    } finally {
      setSaving(false);
    }
  };

  const Option = ({ value, icon: Icon, title, text, disabled }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setMode(value)}
      className={cn(
        "flex-1 min-w-[200px] text-left rounded-xl border-2 p-3 transition",
        mode === value ? "border-primary bg-primary/5" : "border-slate-200 hover:border-slate-300",
        disabled && "opacity-50 cursor-not-allowed",
      )}
    >
      <div className="flex items-center gap-2 font-bold text-slate-900">
        <Icon size={16} /> {title}
      </div>
      <p className="text-xs text-slate-500 mt-1">{text}</p>
    </button>
  );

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
            city.mode === "THIRD_PARTY" ? "bg-violet-100 text-violet-800" : "bg-emerald-100 text-emerald-800",
          )}
        >
          Now: {city.mode === "THIRD_PARTY" ? `Third-party · ${providers.find((x) => x.key === city.provider)?.label || city.provider}` : "Own delivery team"}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap gap-3">
        <Option value="OWN" icon={Bike} title="Own delivery" text="Orders go to our delivery partners in the delivery app." />
        <Option
          value="THIRD_PARTY"
          icon={Truck}
          title="Third-party delivery"
          text="Orders are sent to the partner company automatically once the store marks them Packed. Customers can pay only online (no Cash on Delivery)."
          disabled={!providerReady && city.mode !== "THIRD_PARTY"}
        />
      </div>

      {!providerReady && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-amber-700">
          <AlertTriangle size={13} />
          {p?.productionLocked
            ? "Partner live keys are locked on the server."
            : "Partner API keys are not set on the server yet, so third-party delivery can't be turned on."}
        </p>
      )}

      {mode === "THIRD_PARTY" && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs font-semibold text-slate-600">
            Partner
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
            >
              {providers.map((x) => (
                <option key={x.key} value={x.key}>
                  {x.label}
                  {x.environment === "sandbox" ? " — test mode" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-semibold text-slate-600">
            Vehicle
            <select
              value={vehicleMode}
              onChange={(e) => setVehicleMode(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-sm"
            >
              {(p?.vehicleModes || []).map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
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
          disabled={!dirty || saving}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-white disabled:opacity-40"
        >
          <Save size={13} /> {saving ? "Saving…" : "Save"}
        </button>
      </div>

      {showHistory && (
        <ul className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-600">
          {city.history.map((h, i) => (
            <li key={i}>
              {new Date(h.at).toLocaleString()} — {h.mode === "THIRD_PARTY" ? `Third-party (${h.provider}, ${h.vehicleMode})` : "Own delivery"} by{" "}
              {h.byName || h.byRole} ({h.byRole})
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default CityDeliveryMethodCard;
