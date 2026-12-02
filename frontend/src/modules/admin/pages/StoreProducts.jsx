import React, { useEffect, useMemo, useState } from "react";
import { useSearchParams, Link } from "react-router-dom";
import { toast } from "sonner";
import { Search, RefreshCw, Save, Store, Tag, Undo2 } from "lucide-react";
import { adminStoreOpsApi } from "../services/api/storeOpsApi";
import AvailabilitySwitch from "@shared/components/ui/AvailabilitySwitch";
import { isProductBuyable, ARRIVING_SHORTLY } from "@shared/utils/productAvailability";
import { cn } from "@/lib/utils";

/*
 * Admin: one store's products.
 *  - ON/OFF switch per product and per variant (same switches the seller has)
 *  - Stock mode: "Count quantity" (stock drops with orders; 0 = Arriving Shortly)
 *                or "ON/OFF only" (stock not counted)
 *  - Stock per product / per variant
 *  - This store's own price (otherwise it follows the city price)
 */

const toInput = (n) => (n === null || n === undefined ? "" : String(n));
const num = (s) => (s === "" || s === null || s === undefined ? undefined : Number(s));

const draftFrom = (p) => ({
  stockMode: p.stockMode,
  stock: toInput(p.stock),
  price: toInput(p.price),
  salePrice: toInput(p.salePrice),
  variants: Object.fromEntries(
    (p.variants || []).map((v) => [
      v._id,
      { stock: toInput(v.stock), price: toInput(v.price), salePrice: toInput(v.salePrice) },
    ]),
  ),
});

/** Only what changed, so an untouched price does not become a store override. */
function buildPayload(p, d) {
  const body = {};
  if (d.stockMode !== p.stockMode) body.stockMode = d.stockMode;
  if (num(d.price) !== Number(p.price)) body.price = num(d.price);
  if (num(d.salePrice) !== Number(p.salePrice || 0) && !(d.salePrice === "" && !p.salePrice)) {
    body.salePrice = num(d.salePrice) ?? 0;
  }
  if (!(p.variants || []).length) {
    if (num(d.stock) !== Number(p.stock)) body.stock = num(d.stock);
  } else {
    const variants = [];
    for (const v of p.variants) {
      const dv = d.variants[v._id] || {};
      const change = { _id: v._id };
      if (num(dv.stock) !== Number(v.stock)) change.stock = num(dv.stock);
      if (num(dv.price) !== Number(v.price)) change.price = num(dv.price);
      if (num(dv.salePrice) !== Number(v.salePrice || 0) && !(dv.salePrice === "" && !v.salePrice)) {
        change.salePrice = num(dv.salePrice) ?? 0;
      }
      if (Object.keys(change).length > 1) variants.push(change);
    }
    if (variants.length) body.variants = variants;
  }
  return body;
}

const NumberInput = ({ value, onChange, placeholder, className, prefix }) => (
  <div className={cn("relative", className)}>
    {prefix && <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">{prefix}</span>}
    <input
      type="number"
      min="0"
      step="any"
      inputMode="decimal"
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        "w-full py-1.5 pr-2 border border-slate-200 rounded-lg text-sm font-semibold tabular-nums focus:outline-none focus:border-primary",
        prefix ? "pl-5" : "pl-2",
      )}
    />
  </div>
);

const ProductRow = ({ product, onSaved, onSwitch, busyKey }) => {
  const [draft, setDraft] = useState(() => draftFrom(product));
  const [saving, setSaving] = useState(false);
  useEffect(() => setDraft(draftFrom(product)), [product]);

  const payload = useMemo(() => buildPayload(product, draft), [product, draft]);
  const dirty = Object.keys(payload).length > 0;
  const counts = draft.stockMode !== "toggle";
  const hasVariants = (product.variants || []).length > 0;
  const setVariant = (id, field, value) =>
    setDraft((d) => ({ ...d, variants: { ...d.variants, [id]: { ...d.variants[id], [field]: value } } }));

  const save = async () => {
    setSaving(true);
    try {
      const res = await adminStoreOpsApi.setProductInventory(product._id, payload);
      onSaved(res.data?.result);
      toast.success(`${product.name} saved`);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not save");
    } finally {
      setSaving(false);
    }
  };

  const useCityPrice = async () => {
    setSaving(true);
    try {
      const res = await adminStoreOpsApi.resetProductToCityPrice(product._id);
      toast.success(res.data?.message || "Now follows the city price");
      onSaved(null, true);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not reset price");
    } finally {
      setSaving(false);
    }
  };

  const buyable = isProductBuyable(product);

  return (
    <div className={cn("rounded-2xl border bg-white p-4 shadow-sm", product.isAvailable ? "border-slate-200" : "border-rose-200")}>
      <div className="flex flex-wrap items-center gap-3">
        {product.mainImage ? (
          <img src={product.mainImage} alt="" className="w-12 h-12 rounded-xl object-cover bg-slate-100" />
        ) : (
          <div className="w-12 h-12 rounded-xl bg-slate-100" />
        )}
        <div className="min-w-0 flex-1">
          <p className="font-bold text-slate-900 truncate">{product.name}</p>
          <p className="text-xs text-slate-500">
            {product.category || "—"} ·{" "}
            <span className={buyable ? "text-emerald-700 font-semibold" : "text-rose-600 font-semibold"}>
              Customers see: {buyable ? "Add to Cart" : ARRIVING_SHORTLY}
            </span>
          </p>
        </div>
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold",
            product.priceOverride ? "bg-violet-100 text-violet-800" : "bg-slate-100 text-slate-600",
          )}
          title={product.priceOverride ? "This store has its own price" : "Price comes from the city price"}
        >
          <Tag size={11} /> {product.priceOverride ? "Own price" : "City price"}
        </span>
        <AvailabilitySwitch
          checked={product.isAvailable}
          busy={busyKey === String(product._id)}
          label={`${product.name} availability`}
          onChange={(next) => onSwitch(product, next)}
        />
      </div>

      <div className="mt-3 grid gap-3 md:grid-cols-[auto,1fr] md:items-start">
        <label className="flex flex-col gap-1 text-[11px] font-semibold text-slate-500">
          Stock mode
          <select
            value={draft.stockMode}
            onChange={(e) => setDraft((d) => ({ ...d, stockMode: e.target.value }))}
            className="px-2 py-1.5 border border-slate-200 rounded-lg text-sm font-semibold text-slate-800 bg-white"
          >
            <option value="quantity">Count quantity</option>
            <option value="toggle">ON/OFF only (no count)</option>
          </select>
        </label>

        {!hasVariants ? (
          <div className="grid grid-cols-3 gap-2 max-w-md">
            <label className="text-[11px] font-semibold text-slate-500">
              Stock
              <NumberInput
                value={counts ? draft.stock : ""}
                placeholder={counts ? "0" : "not counted"}
                onChange={(v) => setDraft((d) => ({ ...d, stock: v }))}
                className={counts ? "" : "opacity-50 pointer-events-none"}
              />
            </label>
            <label className="text-[11px] font-semibold text-slate-500">
              Price (MRP)
              <NumberInput prefix="₹" value={draft.price} onChange={(v) => setDraft((d) => ({ ...d, price: v }))} />
            </label>
            <label className="text-[11px] font-semibold text-slate-500">
              Sale price
              <NumberInput
                prefix="₹"
                value={draft.salePrice}
                onChange={(v) => setDraft((d) => ({ ...d, salePrice: v }))}
              />
            </label>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm min-w-[520px]">
              <thead className="text-[11px] text-slate-500">
                <tr>
                  <th className="text-left font-semibold pb-1">Variant</th>
                  <th className="text-left font-semibold pb-1">ON/OFF</th>
                  <th className="text-left font-semibold pb-1 w-24">Stock</th>
                  <th className="text-left font-semibold pb-1 w-28">Price (MRP)</th>
                  <th className="text-left font-semibold pb-1 w-28">Sale price</th>
                </tr>
              </thead>
              <tbody>
                {product.variants.map((v) => {
                  const dv = draft.variants[v._id] || {};
                  return (
                    <tr key={v._id} className="border-t border-slate-100">
                      <td className={cn("py-1.5 pr-2 font-semibold", v.isAvailable ? "text-slate-800" : "text-slate-400 line-through")}>
                        {v.name}
                      </td>
                      <td className="py-1.5 pr-2">
                        <AvailabilitySwitch
                          size="sm"
                          checked={v.isAvailable}
                          busy={busyKey === `${product._id}:${v._id}`}
                          label={`${product.name} ${v.name} availability`}
                          onChange={(next) => onSwitch(product, next, v)}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <NumberInput
                          value={counts ? dv.stock : ""}
                          placeholder={counts ? "0" : "—"}
                          onChange={(val) => setVariant(v._id, "stock", val)}
                          className={counts ? "" : "opacity-50 pointer-events-none"}
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <NumberInput prefix="₹" value={dv.price} onChange={(val) => setVariant(v._id, "price", val)} />
                      </td>
                      <td className="py-1.5">
                        <NumberInput
                          prefix="₹"
                          value={dv.salePrice}
                          onChange={(val) => setVariant(v._id, "salePrice", val)}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {product.priceOverride && (
          <button
            type="button"
            disabled={saving}
            onClick={useCityPrice}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <Undo2 size={13} /> Use city price
          </button>
        )}
        {dirty && (
          <button
            type="button"
            onClick={() => setDraft(draftFrom(product))}
            disabled={saving}
            className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:bg-slate-50"
          >
            Cancel
          </button>
        )}
        <button
          type="button"
          disabled={!dirty || saving}
          onClick={save}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-primary text-white text-xs font-bold disabled:opacity-40"
        >
          <Save size={13} /> {saving ? "Saving…" : "Save"}
        </button>
      </div>
      {dirty && (payload.price !== undefined || payload.salePrice !== undefined || payload.variants?.some((v) => v.price !== undefined || v.salePrice !== undefined)) && (
        <p className="mt-1 text-right text-[11px] text-violet-700">
          Changing the price here gives this store its own price (city price changes will skip it).
        </p>
      )}
    </div>
  );
};

const StoreProducts = () => {
  const [params, setParams] = useSearchParams();
  const sellerId = params.get("sellerId") || "";
  const [sellers, setSellers] = useState([]);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all"); // all | off | arriving
  const [busyKey, setBusyKey] = useState(null);

  useEffect(() => {
    adminStoreOpsApi
      .getSalesReportSellers()
      .then((res) => {
        const list = res.data?.results ?? res.data?.result;
        setSellers(Array.isArray(list) ? list : []);
      })
      .catch(() => setSellers([]));
  }, []);

  const load = async () => {
    if (!sellerId) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const res = await adminStoreOpsApi.getSellerStoreProducts(sellerId);
      setData(res.data?.result || null);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not load store products");
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [sellerId]); // eslint-disable-line react-hooks/exhaustive-deps

  const replaceProduct = (updated) =>
    setData((d) =>
      d ? { ...d, items: d.items.map((p) => (String(p._id) === String(updated._id) ? { ...p, ...updated } : p)) } : d,
    );

  const onSwitch = async (product, isAvailable, variant = null) => {
    const key = variant ? `${product._id}:${variant._id}` : String(product._id);
    setBusyKey(key);
    try {
      const res = await adminStoreOpsApi.setProductAvailability(product._id, {
        isAvailable,
        ...(variant ? { variantId: variant._id } : {}),
      });
      if (res.data?.result?._id) replaceProduct(res.data.result);
    } catch (err) {
      toast.error(err?.response?.data?.message || "Could not update");
    } finally {
      setBusyKey(null);
    }
  };

  const items = useMemo(() => data?.items || [], [data]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter((p) => {
      if (filter === "off" && p.isAvailable) return false;
      if (filter === "arriving" && isProductBuyable(p)) return false;
      return !term || `${p.name} ${p.category}`.toLowerCase().includes(term);
    });
  }, [items, search, filter]);
  const arrivingCount = items.filter((p) => !isProductBuyable(p)).length;

  return (
    <div className="space-y-5 pb-10">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900">Store Products</h1>
          <p className="text-sm text-slate-500 mt-1">
            Pick a store to set its stock, ON/OFF switches and its own price.{" "}
            <Link to="/admin/city-pricing" className="text-primary font-semibold underline">
              City prices
            </Link>{" "}
            apply to every store in a city.
          </p>
        </div>
        <label className="flex flex-col gap-1 text-xs font-semibold text-slate-600 md:min-w-[300px]">
          Store
          <select
            value={sellerId}
            onChange={(e) => setParams(e.target.value ? { sellerId: e.target.value } : {})}
            className="px-3 py-2 border border-slate-200 rounded-lg text-sm font-semibold bg-white"
          >
            <option value="">Select a store…</option>
            {sellers.map((s) => (
              <option key={s._id} value={s._id}>
                {s.shopName || s.name}
                {s.city ? ` – ${s.city}` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      {!sellerId ? (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-12 text-center text-slate-500">
          <Store className="mx-auto mb-2 text-slate-300" size={32} />
          Select a store to see its products.
        </div>
      ) : (
        <>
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
                ["all", `All (${items.length})`],
                ["off", `Switched OFF (${items.filter((p) => !p.isAvailable).length})`],
                ["arriving", `Arriving Shortly (${arrivingCount})`],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFilter(key)}
                  className={cn(
                    "px-3 py-2 rounded-xl text-xs font-bold border whitespace-nowrap",
                    filter === key ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-600 border-slate-200",
                  )}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                onClick={load}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
                aria-label="Refresh"
              >
                <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
              </button>
            </div>
          </div>

          {loading && !items.length ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div key={i} className="h-28 rounded-2xl bg-slate-100 animate-pulse" />
              ))}
            </div>
          ) : visible.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
              No products match.
            </div>
          ) : (
            <div className="space-y-3">
              {visible.map((p) => (
                <ProductRow
                  key={p._id}
                  product={p}
                  busyKey={busyKey}
                  onSwitch={onSwitch}
                  onSaved={(updated, reload) => (reload || !updated ? load() : replaceProduct(updated))}
                />
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default StoreProducts;
