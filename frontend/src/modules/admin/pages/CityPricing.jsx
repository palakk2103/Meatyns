import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Search, RefreshCw, Save, MapPin, AlertTriangle } from "lucide-react";
import { adminStoreOpsApi } from "../services/api/storeOpsApi";
import { cn } from "@/lib/utils";

/*
 * Admin: set each product's price once per city (e.g. Kolhapur vs Pune).
 * Saving re-prices every store in that city, except stores that were given
 * their own price on the Store Products page. New stores in the city start
 * with the city price.
 */

const toInput = (n) => (n === null || n === undefined ? "" : String(n));

const draftFrom = (cell) => ({
  price: toInput(cell?.price),
  salePrice: toInput(cell?.salePrice),
  variants: Object.fromEntries(
    (cell?.variants || []).map((v) => [v.name, { price: toInput(v.price), salePrice: toInput(v.salePrice) }]),
  ),
});

const sameDraft = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const PriceInput = ({ value, onChange, label }) => (
  <div className="relative">
    <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">₹</span>
    <input
      type="number"
      min="0"
      step="any"
      inputMode="decimal"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full pl-5 pr-2 py-1.5 border border-slate-200 rounded-lg text-sm font-semibold tabular-nums focus:outline-none focus:border-primary"
    />
  </div>
);

const ProductPriceRow = ({ product, city, cityLabel, onSaved }) => {
  const cell = product.cities[city];
  const initial = useMemo(() => draftFrom(cell), [cell]);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(initial), [initial]);

  if (!cell) return null;
  const dirty = !sameDraft(draft, initial);
  const hasVariants = product.variantNames.length > 0;

  const save = async () => {
    if (draft.price === "") {
      toast.error("Enter a price");
      return;
    }
    setSaving(true);
    try {
      const res = await adminStoreOpsApi.saveCityPrice({
        productName: product.name,
        city: cityLabel,
        price: draft.price,
        salePrice: draft.salePrice,
        variants: product.variantNames.map((name) => ({
          name,
          price: draft.variants[name]?.price ?? "",
          salePrice: draft.variants[name]?.salePrice ?? "",
        })),
      });
      toast.success(`${product.name} (${cityLabel}): ${res.data?.message || "saved"}`);
      onSaved();
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save price");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        {product.image ? (
          <img src={product.image} alt="" className="w-11 h-11 rounded-xl object-cover bg-slate-100" />
        ) : (
          <div className="w-11 h-11 rounded-xl bg-slate-100" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-bold text-slate-900 truncate">{product.name}</p>
          <p className="text-xs text-slate-500">
            {cell.stores} store{cell.stores === 1 ? "" : "s"} in {cityLabel}
            {cell.overrides > 0 && (
              <span className="text-violet-700"> · {cell.overrides} with own price (not changed)</span>
            )}
            {!cell.saved && <span className="text-amber-700"> · no city price saved yet</span>}
          </p>
        </div>
        {cell.mixed && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
            <AlertTriangle size={11} /> Stores differ — save to make them equal
          </span>
        )}
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm min-w-[420px]">
          <thead className="text-[11px] text-slate-500">
            <tr>
              <th className="text-left font-semibold pb-1">{hasVariants ? "Variant" : ""}</th>
              <th className="text-left font-semibold pb-1 w-32">Price (MRP)</th>
              <th className="text-left font-semibold pb-1 w-32">Sale price</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="py-1 pr-2 text-slate-600 font-semibold">{hasVariants ? "Base / card price" : "Price"}</td>
              <td className="py-1 pr-2">
                <PriceInput label="Price" value={draft.price} onChange={(v) => setDraft((d) => ({ ...d, price: v }))} />
              </td>
              <td className="py-1">
                <PriceInput
                  label="Sale price"
                  value={draft.salePrice}
                  onChange={(v) => setDraft((d) => ({ ...d, salePrice: v }))}
                />
              </td>
            </tr>
            {product.variantNames.map((name) => (
              <tr key={name} className="border-t border-slate-100">
                <td className="py-1 pr-2 text-slate-800 font-semibold">{name}</td>
                <td className="py-1 pr-2">
                  <PriceInput
                    label={`${name} price`}
                    value={draft.variants[name]?.price ?? ""}
                    onChange={(v) =>
                      setDraft((d) => ({ ...d, variants: { ...d.variants, [name]: { ...d.variants[name], price: v } } }))
                    }
                  />
                </td>
                <td className="py-1">
                  <PriceInput
                    label={`${name} sale price`}
                    value={draft.variants[name]?.salePrice ?? ""}
                    onChange={(v) =>
                      setDraft((d) => ({
                        ...d,
                        variants: { ...d.variants, [name]: { ...d.variants[name], salePrice: v } },
                      }))
                    }
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex justify-end gap-2">
        {dirty && (
          <button
            type="button"
            onClick={() => setDraft(initial)}
            className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-50"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={save}
          disabled={saving || (!dirty && cell.saved && !cell.mixed)}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-white text-xs font-bold disabled:opacity-40"
        >
          <Save size={13} /> {saving ? "Saving…" : `Save for all ${cityLabel} stores`}
        </button>
      </div>
    </div>
  );
};

const CityPricing = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [city, setCity] = useState(null);
  const [search, setSearch] = useState("");

  const load = async () => {
    setLoading(true);
    try {
      const res = await adminStoreOpsApi.getCityPricing();
      const result = res.data?.result || null;
      setData(result);
      const named = (result?.cities || []).filter((c) => c.city);
      setCity((current) => (current && named.some((c) => c.city === current) ? current : named[0]?.city || null));
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load city prices");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const cities = (data?.cities || []).filter((c) => c.city);
  const noCity = (data?.cities || []).find((c) => !c.city);
  const current = cities.find((c) => c.city === city);
  const products = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.products || []).filter(
      (p) => p.cities[city] && (!term || p.name.toLowerCase().includes(term)),
    );
  }, [data, city, search]);

  return (
    <div className="space-y-5 pb-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">City Pricing</h1>
          <p className="text-sm text-slate-500 mt-1">
            Set a product’s price once for a city; every store in that city gets it. To give one store a different
            price, use{" "}
            <Link to="/admin/store-products" className="text-primary font-semibold underline">
              Store Products
            </Link>
            .
          </p>
        </div>
        <button
          type="button"
          onClick={load}
          className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-semibold"
        >
          <RefreshCw size={15} className={loading ? "animate-spin" : ""} /> Refresh
        </button>
      </div>

      {noCity && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <AlertTriangle size={16} className="shrink-0 mt-0.5" />
          {noCity.sellerCount} store{noCity.sellerCount === 1 ? " has" : "s have"} no city set, so city prices
          don’t reach {noCity.sellerCount === 1 ? "it" : "them"}. Set the city on the seller’s profile, or give
          {noCity.sellerCount === 1 ? " it" : " them"} prices on Store Products.
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 rounded-2xl bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : cities.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          No approved stores with a city yet.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {cities.map((c) => (
              <button
                key={c.city}
                type="button"
                onClick={() => setCity(c.city)}
                className={cn(
                  "inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border text-sm font-bold",
                  c.city === city ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-200",
                )}
              >
                <MapPin size={14} /> {c.label}
                <span className={cn("text-xs font-semibold", c.city === city ? "text-white/70" : "text-slate-400")}>
                  {c.sellerCount} store{c.sellerCount === 1 ? "" : "s"}
                </span>
              </button>
            ))}
          </div>

          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search products"
              className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:border-primary"
            />
          </div>

          <div className="space-y-3">
            {products.map((p) => (
              <ProductPriceRow
                key={`${p.key}|${city}`}
                product={p}
                city={city}
                cityLabel={current?.label || city}
                onSaved={load}
              />
            ))}
            {products.length === 0 && (
              <p className="text-sm text-slate-500 text-center py-8">No products match.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default CityPricing;
