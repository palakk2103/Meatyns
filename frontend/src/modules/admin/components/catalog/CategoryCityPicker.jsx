import React, { useEffect, useState } from "react";
import { MapPin } from "lucide-react";
import { cn } from "@/lib/utils";
import { adminApi } from "../../services/adminApi";

/**
 * "Sold in cities" picker for a category.
 * value = [] means every city (the default). Otherwise only the ticked
 * cities' stores sell this category and everything under it.
 */
const CategoryCityPicker = ({ value = [], onChange, inheritedNote = "", parentCities = [] }) => {
  const [cities, setCities] = useState([]);
  const [loading, setLoading] = useState(true);
  const selected = Array.isArray(value) ? value : [];
  const allCities = selected.length === 0;

  useEffect(() => {
    let alive = true;
    adminApi
      .getStoreCities()
      .then((res) => {
        if (alive) setCities(res.data?.results || res.data?.result || []);
      })
      .catch(() => {
        if (alive) setCities([]);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  // A city saved earlier that no store uses any more is still shown.
  const options = [
    ...cities,
    ...selected
      .filter((c) => !cities.some((o) => o.city === c))
      .map((c) => ({ city: c, label: c, storeCount: 0 })),
  ];

  const labelOf = (c) => options.find((o) => o.city === c)?.label || c;
  const parentLimited = Array.isArray(parentCities) && parentCities.length > 0;

  const toggle = (city) => {
    const next = selected.includes(city) ? selected.filter((c) => c !== city) : [...selected, city];
    onChange(next);
  };

  return (
    <div className="space-y-1.5">
      <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1">
        <MapPin className="h-3.5 w-3.5" /> Sold in cities
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onChange([])}
          className={cn(
            "px-3 py-1.5 rounded-xl text-xs font-bold border transition-all",
            allCities
              ? "bg-rose-600 text-white border-rose-600"
              : "bg-slate-50 text-slate-600 border-slate-200 hover:border-rose-300",
          )}
        >
          {parentLimited ? "Same as parent" : "All cities"}
        </button>
        {loading && <span className="text-xs text-slate-400 self-center">Loading cities...</span>}
        {options.map((o) => {
          const on = selected.includes(o.city);
          return (
            <button
              type="button"
              key={o.city}
              onClick={() => toggle(o.city)}
              className={cn(
                "px-3 py-1.5 rounded-xl text-xs font-bold border transition-all capitalize",
                on
                  ? "bg-rose-600 text-white border-rose-600"
                  : "bg-slate-50 text-slate-600 border-slate-200 hover:border-rose-300",
              )}
            >
              {o.label}
              {o.storeCount ? ` (${o.storeCount})` : ""}
            </button>
          );
        })}
      </div>
      <p className="text-[11px] text-slate-500">
        {allCities
          ? parentLimited
            ? `Follows the parent category: only customers in ${parentCities.map(labelOf).join(", ")} see it.`
            : "Customers in every city see this category."
          : `Only customers in ${selected.map(labelOf).join(", ")} see this category and its products. Other cities do not.`}
        {inheritedNote ? ` ${inheritedNote}` : ""}
      </p>
    </div>
  );
};

export const CityBadge = ({ cities }) => {
  if (!Array.isArray(cities) || cities.length === 0) return null;
  return (
    <span
      className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border bg-sky-50 text-sky-700 border-sky-200 inline-flex items-center gap-1"
      title="Sold only in these cities"
    >
      <MapPin className="h-3 w-3" />
      {cities.join(", ")}
    </span>
  );
};

export default CategoryCityPicker;
