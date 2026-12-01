import React, { useEffect, useState } from "react";
import { customerApi } from "../../services/customerApi";
import { useLocation } from "../../context/LocationContext";
import { isMasalaHeader } from "../../utils/categoryFilter";
import { sortByDisplayOrder } from "../../utils/productDisplayOrder";
import TopPicksSection from "./TopPicksSection";

// Home section listing products of the "Masala & Spice Mixes" header category.
const MasalaSection = ({ categories = [] }) => {
  const [products, setProducts] = useState([]);
  const { currentLocation } = useLocation();
  const masalaHeader = (categories || []).find(
    (c) => c?.type !== "category" && isMasalaHeader(c?.name)
  );
  const headerId = masalaHeader?._id || masalaHeader?.id;
  const lat = currentLocation?.latitude;
  const lng = currentLocation?.longitude;

  useEffect(() => {
    if (!headerId) return undefined;
    let cancelled = false;
    // With a location, only products from stores that serve it are listed.
    const params = { headerId, limit: 100 };
    if (Number.isFinite(lat) && Number.isFinite(lng)) Object.assign(params, { lat, lng });
    customerApi
      .getProducts(params)
      .then((res) => {
        const raw = res?.data?.result;
        const list = Array.isArray(res?.data?.results)
          ? res.data.results
          : Array.isArray(raw?.items)
            ? raw.items
            : Array.isArray(raw)
              ? raw
              : [];
        if (!cancelled) setProducts(sortByDisplayOrder(list).map((p) => ({ ...p, id: p._id })));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [headerId, lat, lng]);

  if (!headerId || products.length === 0) return null;

  return (
    <TopPicksSection
      products={products}
      curated
      title="Masala & Spice Mixes"
      icon="🌶️"
      viewAllPath={`/category/${headerId}`}
    />
  );
};

export default React.memo(MasalaSection);
