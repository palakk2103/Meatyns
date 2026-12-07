import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import CityDeliveryMethodCard from "@shared/components/CityDeliveryMethodCard";
import { sellerApi } from "../services/sellerApi";

/** Seller: who delivers the orders of the seller's city (own team vs third-party partner). */
const DeliveryMethod = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const res = await sellerApi.getDeliveryMethod();
      setData(res.data?.result || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load delivery method");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async (body) => {
    try {
      const res = await sellerApi.saveDeliveryMethod(body);
      toast.success(res.data?.message || "Saved");
      await load();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save");
    }
  };

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h1 className="text-2xl font-black text-slate-900">Delivery Method</h1>
        <p className="text-sm text-slate-500 mt-1 max-w-2xl">
          Choose who delivers orders in your city. This applies to every store in the city and to new orders only.
          Admin can also change it.
        </p>
      </div>
      {loading && !data ? (
        <p className="text-sm text-slate-500">Loading…</p>
      ) : data?.cityMissing ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          Your store has no city set. Add your city in Profile first.
        </p>
      ) : data?.city ? (
        <CityDeliveryMethodCard city={data.city} providers={data.providers || []} onSave={save} />
      ) : null}
    </div>
  );
};

export default DeliveryMethod;
