import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import CityCodRulesCard from "@shared/components/CityCodRulesCard";
import { sellerApi } from "../services/sellerApi";

/** Seller: Cash on Delivery on/off and max COD weight for the seller's city. */
const CodRules = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await sellerApi.getCodRules();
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

  const save = async (body) => {
    try {
      const res = await sellerApi.saveCodRules(body);
      toast.success(res.data?.message || "Saved");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save");
    }
  };

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h1 className="text-2xl font-black text-slate-900">COD Rules</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-2xl">
          Choose whether customers in your city can pay Cash on Delivery, and the maximum weight of a COD order.
          This applies to every store in the city and to new orders only. Admin can also change it.
        </p>
      </div>
      {loading && !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : data?.cityMissing ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Your store has no city set. Add your city in Profile first.
        </p>
      ) : data?.city ? (
        <CityCodRulesCard city={data.city} onSave={save} />
      ) : null}
    </div>
  );
};

export default CodRules;
