import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import CityCodRulesCard from "@shared/components/CityCodRulesCard";
import { adminPaymentConfigApi } from "../services/api/paymentConfigApi";

/*
 * Admin: per city, allow or hide Cash on Delivery, and cap the weight (kg) of
 * a COD order. Sellers can change their own city too. Applies to new orders.
 */
const CityCodRules = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await adminPaymentConfigApi.getCities();
      setData(res.data?.result || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load COD rules");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async (city, body) => {
    try {
      const res = await adminPaymentConfigApi.saveCity(city.city, body);
      toast.success(res.data?.message || "Saved");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save");
    }
  };

  const cities = data?.cities || [];

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-wrap items-start gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">City COD Rules</h1>
          <p className="text-sm text-slate-500 mt-1 max-w-2xl">
            Choose for each city whether customers can pay Cash on Delivery or only online, and the maximum weight a
            COD order may have. Heavier orders must be paid online. Sellers can change the rules of their own city too.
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

      {loading && !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : cities.length === 0 ? (
        <p className="text-sm text-slate-500">No approved stores yet. A city shows up here when its first store is approved.</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {cities.map((c) => (
            <CityCodRulesCard key={c.city} city={c} onSave={(body) => save(c, body)} />
          ))}
        </div>
      )}
    </div>
  );
};

export default CityCodRules;
