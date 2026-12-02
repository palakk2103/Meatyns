import React, { useEffect, useState } from "react";
import { Store } from "lucide-react";
import StoreHoursManager from "../components/StoreHoursManager";
import HolidayManager from "../components/HolidayManager";
import { sellerApi } from "../services/sellerApi";
import { describeStoreStatus } from "@shared/utils/storeStatus";
import { cn } from "@/lib/utils";

/** Seller: weekly opening hours + holidays, with what customers see right now. */
const StoreTiming = () => {
  const [status, setStatus] = useState(null);

  const loadStatus = () =>
    sellerApi
      .getProfile()
      .then((res) => setStatus(res.data?.result?.storeStatus || null))
      .catch(() => setStatus(null));

  useEffect(() => {
    sellerApi
      .getProfile()
      .then((res) => setStatus(res.data?.result?.storeStatus || null))
      .catch(() => setStatus(null));
  }, []);

  const text = describeStoreStatus(status);

  return (
    <div className="space-y-6 pb-10">
      <div>
        <h1 className="text-2xl font-black text-slate-900">Store Timing & Holidays</h1>
        <p className="text-sm text-slate-500 mt-1">
          Customers and admin see your opening hours and holidays.
        </p>
      </div>

      {text && (
        <div
          className={cn(
            "flex items-start gap-3 rounded-2xl border px-4 py-3",
            text.isOpen ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900",
          )}
        >
          <Store size={18} className="shrink-0 mt-0.5" />
          <div className="text-sm">
            <p className="font-bold">Customers see right now: {text.title}</p>
            {text.detail && <p className="opacity-80">{text.detail}</p>}
          </div>
        </div>
      )}

      <StoreHoursManager onSaved={loadStatus} />
      <HolidayManager onChange={(next) => (next ? setStatus(next) : loadStatus())} />
    </div>
  );
};

export default StoreTiming;
