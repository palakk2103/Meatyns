import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, PlugZap, Truck } from "lucide-react";
import CityDeliveryMethodCard from "@shared/components/CityDeliveryMethodCard";
import { adminDeliveryConfigApi } from "../services/api/deliveryConfigApi";

/*
 * Admin: choose per city whether orders are delivered by our own delivery
 * team or by a third-party partner (Delhivery). Cities appear automatically
 * when their first store is approved. Changes apply to new orders only.
 */
const CityDeliveryMethod = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await adminDeliveryConfigApi.getCities();
      setData(res.data?.result || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load delivery settings");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async (city, body) => {
    try {
      const res = await adminDeliveryConfigApi.saveCity(city.city, body);
      toast.success(res.data?.message || "Saved");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save");
    }
  };

  const test = async (provider) => {
    setTesting(true);
    try {
      const res = await adminDeliveryConfigApi.testProvider(provider);
      toast.success(res.data?.message || "Connected");
    } catch (err) {
      toast.error(err?.response?.data?.message || "Connection failed");
    } finally {
      setTesting(false);
    }
  };

  const providers = data?.providers || [];
  const cities = data?.cities || [];

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">City Delivery Method</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Pick who delivers each city's orders. With third-party delivery on, every new order of that city is sent
            to the partner as soon as the store accepts it, and our delivery partners don't see it. Orders placed
            before a change keep their old method.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-bold text-slate-600"
        >
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {providers.map((p) => (
        <div key={p.key} className="flex flex-wrap items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
          <Truck size={16} className="text-violet-700" />
          <span className="font-bold text-slate-900">{p.label}</span>
          <span className={p.configured ? "text-emerald-700 font-semibold" : "text-amber-700 font-semibold"}>
            {p.configured ? "API keys set" : "API keys missing"}
          </span>
          <span className="rounded bg-white px-2 py-0.5 text-xs font-bold text-slate-600 border border-slate-200">
            {p.environment === "sandbox" ? "Test (sandbox) keys" : "Live keys"}
          </span>
          {!p.webhookConfigured && p.configured && (
            <span className="text-xs text-slate-500">Status updates by polling (webhook not set)</span>
          )}
          <button
            type="button"
            disabled={!p.configured || testing}
            onClick={() => test(p.key)}
            className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-slate-700 border border-slate-200 disabled:opacity-40"
          >
            <PlugZap size={13} /> {testing ? "Testing…" : "Test connection"}
          </button>
        </div>
      ))}

      {loading && !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : cities.length === 0 ? (
        <p className="text-sm text-slate-500">No approved stores yet. A city shows up here when its first store is approved.</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {cities.map((c) => (
            <CityDeliveryMethodCard key={c.city} city={c} providers={providers} onSave={(body) => save(c, body)} />
          ))}
        </div>
      )}
    </div>
  );
};

export default CityDeliveryMethod;
