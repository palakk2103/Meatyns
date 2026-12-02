import React, { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Search, RefreshCw, PackageCheck, PackageX, Info } from "lucide-react";
import { sellerApi } from "../services/sellerApi";
import AvailabilitySwitch from "@shared/components/ui/AvailabilitySwitch";
import { cn } from "@/lib/utils";

/**
 * Seller "Products" page: switch products and their variants ON or OFF.
 * ON  -> customers can add it to the cart.
 * OFF -> customers see "Arriving Shortly" (a variant shows greyed out).
 * Product details, prices and stock are managed by admin.
 */
const ProductAvailability = () => {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all"); // all | on | off
  const [busyKey, setBusyKey] = useState(null);

  const load = async () => {
    setLoading(true);
    try {
      const res = await sellerApi.getAvailabilityList();
      const list = res.data?.results ?? res.data?.result;
      setItems(Array.isArray(list) ? list : []);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load products");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const toggle = async (product, isAvailable, variant = null) => {
    const key = variant ? `${product._id}:${variant._id}` : String(product._id);
    setBusyKey(key);
    try {
      const res = await sellerApi.setAvailability(product._id, {
        isAvailable,
        ...(variant ? { variantId: variant._id } : {}),
      });
      const updated = res.data?.result;
      if (updated?._id) {
        setItems((prev) => prev.map((p) => (String(p._id) === String(updated._id) ? { ...p, ...updated } : p)));
      }
      const what = variant ? `${product.name} – ${variant.name}` : product.name;
      toast.success(`${what} is now ${isAvailable ? "ON (available)" : "OFF (Arriving Shortly)"}`);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not update");
    } finally {
      setBusyKey(null);
    }
  };

  const counts = useMemo(
    () => ({
      all: items.length,
      on: items.filter((p) => p.isAvailable).length,
      off: items.filter((p) => !p.isAvailable).length,
    }),
    [items],
  );

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((p) => {
      if (filter === "on" && !p.isAvailable) return false;
      if (filter === "off" && p.isAvailable) return false;
      if (!term) return true;
      return `${p.name} ${p.category}`.toLowerCase().includes(term);
    });
  }, [items, search, filter]);

  return (
    <div className="space-y-5 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">Products</h1>
          <p className="text-sm text-slate-500 mt-1">
            Switch a product or a size OFF when you can’t supply it. Customers then see{" "}
            <span className="font-semibold">“Arriving Shortly”</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-sky-100 bg-sky-50 px-4 py-3 text-xs text-sky-900">
        <Info size={16} className="shrink-0 mt-0.5" />
        <span>
          Product names, photos, prices and stock are managed by Meatyns admin. If something looks wrong, contact
          admin support.
        </span>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search products"
            className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:border-primary"
          />
        </div>
        <div className="flex gap-2">
          {[
            ["all", `All (${counts.all})`],
            ["on", `ON (${counts.on})`],
            ["off", `OFF (${counts.off})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                "px-3 py-2 rounded-xl text-xs font-bold border",
                filter === key ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && !items.length ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No products match.
        </div>
      ) : (
        <div className="space-y-3">
          {visible.map((p) => (
            <div
              key={p._id}
              className={cn(
                "rounded-2xl border bg-white p-4 shadow-sm",
                p.isAvailable ? "border-slate-200" : "border-rose-200 bg-rose-50/30",
              )}
            >
              <div className="flex items-center gap-3">
                {p.mainImage ? (
                  <img src={p.mainImage} alt="" className="w-14 h-14 rounded-xl object-cover bg-slate-100 shrink-0" />
                ) : (
                  <div className="w-14 h-14 rounded-xl bg-slate-100 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-slate-900 truncate">{p.name}</p>
                  <p className="text-xs text-slate-500 truncate">
                    {[p.category, p.weight].filter(Boolean).join(" · ")}
                  </p>
                  <p
                    className={cn(
                      "mt-1 inline-flex items-center gap-1 text-[11px] font-bold",
                      p.isAvailable ? "text-emerald-700" : "text-rose-600",
                    )}
                  >
                    {p.isAvailable ? <PackageCheck size={13} /> : <PackageX size={13} />}
                    {p.isAvailable ? "Customers can order" : "Customers see “Arriving Shortly”"}
                  </p>
                </div>
                <AvailabilitySwitch
                  checked={p.isAvailable}
                  busy={busyKey === String(p._id)}
                  label={`${p.name} availability`}
                  onChange={(next) => toggle(p, next)}
                />
              </div>

              {p.variants?.length > 0 && (
                <div className="mt-3 pt-3 border-t border-slate-100 grid gap-2 sm:grid-cols-2">
                  {p.variants.map((v) => (
                    <div
                      key={v._id}
                      className={cn(
                        "flex items-center justify-between gap-3 rounded-xl border px-3 py-2",
                        v.isAvailable ? "border-slate-200 bg-slate-50/60" : "border-slate-200 bg-slate-100",
                      )}
                    >
                      <span
                        className={cn(
                          "text-sm font-semibold truncate",
                          v.isAvailable ? "text-slate-800" : "text-slate-400 line-through",
                        )}
                      >
                        {v.name}
                      </span>
                      <AvailabilitySwitch
                        size="sm"
                        checked={v.isAvailable}
                        busy={busyKey === `${p._id}:${v._id}`}
                        label={`${p.name} ${v.name} availability`}
                        onChange={(next) => toggle(p, next, v)}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default ProductAvailability;
