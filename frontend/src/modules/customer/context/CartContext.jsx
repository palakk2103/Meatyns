import React, { createContext, useContext, useState, useEffect, useMemo, useRef } from "react";
import { customerApi } from "../services/customerApi";
import { useAuth } from "../../../core/context/AuthContext";
import { getJSON, setJSON, remove as removeStorage, STORAGE_KEYS } from "@core/utils/storage";
import { trackAddToCart } from "@/core/meta/pixelService";
import { toast } from "sonner";
import { ARRIVING_SHORTLY, isProductBuyable, isVariantBuyable } from "@shared/utils/productAvailability";

// Last line of defence for every "Add to Cart" button (some home sections draw
// their own cards): refuse products/sizes switched OFF and closed stores.
// Only explicit flags block, so older cart/reorder objects still work.
const findVariantBySku = (product, sku) =>
  (Array.isArray(product?.variants) ? product.variants : []).find(
    (v) => String(v?.sku || "").trim() === sku || (!v?.sku && String(v?.name || "").trim() === sku),
  );
const getAddToCartBlockReason = (product, variantSku) => {
  if (product?.isStoreOpen === false || product?.sellerId?.isStoreOpen === false) {
    return "Shop is currently closed and not accepting orders";
  }
  if (!isProductBuyable(product)) return `${product?.name || "This item"}: ${ARRIVING_SHORTLY}`;
  const variant = variantSku ? findVariantBySku(product, variantSku) : null;
  if (variant && !isVariantBuyable(product, variant)) {
    return `${variant.name || "This size"}: ${ARRIVING_SHORTLY}`;
  }
  return "";
};

const CartContext = createContext();

const loadGuestCart = () => {
  const parsed = getJSON(STORAGE_KEYS.CART, []);
  if (!Array.isArray(parsed)) {
    removeStorage(STORAGE_KEYS.CART);
    return [];
  }
  return parsed;
};

export const useCart = () => useContext(CartContext);

export const CartProvider = ({ children }) => {
  const { isAuthenticated } = useAuth();
  const [cart, setCart] = useState(() => loadGuestCart());

  const [loading, setLoading] = useState(false);
  const pendingRequestsRef = React.useRef(0);
  const lsDebounceRef = useRef(null);

  // Clear cart locally when user logs out is handled by the useEffect dependency on isAuthenticated
  const normalizeBackendCart = (items) => {
    if (!items || !Array.isArray(items)) return [];
    return items
      .filter((item) => Boolean(item?.productId))
      .map((item) => {
        const product = item.productId;
        const variantKey = String(item.variantSku || "").trim();
        const { price, salePrice, variantName } = resolveVariantPricing(product, variantKey);
        const pId = String(product?._id || product?.id || "");
        return {
          ...product,
          id: pId,
          _id: pId,
          quantity: Number(item.quantity) || 1,
          variantSku: variantKey,
          variantName,
          price,
          salePrice,
          image: product?.mainImage || product?.image, // Handle mapping for frontend
        };
      });
  };

  const parseWeightToGramsOrUnits = (name) => {
    if (!name) return { value: 1, unit: "unit" };
    const cleanName = name.toLowerCase().trim();
    const match = cleanName.match(/^([\d.]+)\s*(kg|g|pack|packet|pc|pcs|unit|ltr|ml)?/);
    if (!match) return { value: 1, unit: "unit" };
    const value = parseFloat(match[1]) || 1;
    const unit = match[2] || "unit";
    if (unit === "kg") return { value: value * 1000, unit: "g" };
    if (unit === "ltr") return { value: value * 1000, unit: "ml" };
    return { value, unit };
  };

  const resolveVariantPricing = (product, variantSku = "") => {
    const normalizedKey = String(variantSku || "").trim();
    const variants = Array.isArray(product?.variants) ? product.variants : [];
    if (!variants.length) {
      return {
        price: Number(product?.price || 0),
        salePrice: Number(product?.salePrice || 0),
        variantName: "",
      };
    }

    const hit = variants.find(
      (v) =>
        String(v?.sku || "").trim() === normalizedKey ||
        String(v?.name || "").trim() === normalizedKey,
    );

    let price = Number(hit?.price || product?.price || 0);
    let salePrice = Number(hit?.salePrice || 0);

    const baseVariant = variants[0];
    if (baseVariant && hit && baseVariant.sku !== hit.sku) {
      const basePrice = Number(baseVariant.price || product?.price || 0);
      const baseSalePrice = Number(baseVariant.salePrice || product?.salePrice || 0);
      
      if (price === Number(product?.price || 0) || price === 0) {
        const baseW = parseWeightToGramsOrUnits(baseVariant.name);
        const selW = parseWeightToGramsOrUnits(hit.name);
        if (baseW.unit === selW.unit && baseW.value > 0) {
          const ratio = selW.value / baseW.value;
          price = Math.round(basePrice * ratio);
          if (baseSalePrice > 0) {
            salePrice = Math.round(baseSalePrice * ratio);
          } else {
            salePrice = 0;
          }
        }
      }
    }

    const candidateTiers = Array.isArray(hit?.tieredPricing) && hit.tieredPricing.length > 0
      ? hit.tieredPricing
      : (Array.isArray(product?.tieredPricing) ? product.tieredPricing : []);

    return {
      price,
      salePrice,
      variantName: String(hit?.name || "").trim(),
      tieredPricing: candidateTiers,
    };
  };

  const resolveItemEffectivePrice = (item, quantity = 1) => {
    const baseUnit =
      Number(item?.salePrice || 0) > 0 && Number(item?.salePrice) < Number(item?.price || 0)
        ? Number(item.salePrice)
        : Number(item?.price || 0);

    const tiers = Array.isArray(item?.tieredPricing) ? item.tieredPricing : [];
    const q = Number(quantity || 0);
    if (!tiers.length || q <= 0) {
      return { unitPrice: baseUnit, appliedTier: null };
    }

    const eligible = tiers
      .filter((t) => t && Number(t.minQty) > 0 && Number(t.minQty) <= q)
      .sort((a, b) => Number(b.minQty) - Number(a.minQty));

    if (!eligible.length) {
      return { unitPrice: baseUnit, appliedTier: null };
    }

    const bestTier = eligible[0];
    const fixed = Number(bestTier.fixedUnitPrice || 0);
    const pct = Number(bestTier.discountPercentage || 0);
    let tieredPrice = baseUnit;

    if (fixed > 0) {
      tieredPrice = Math.min(fixed, baseUnit);
    } else if (pct > 0) {
      const clampedPct = Math.min(Math.max(pct, 0), 100);
      tieredPrice = Math.round(baseUnit * (1 - clampedPct / 100));
    }

    tieredPrice = Math.max(0, Math.min(tieredPrice, baseUnit));
    return {
      unitPrice: tieredPrice,
      appliedTier: {
        minQty: Number(bestTier.minQty),
        discountPercentage: pct,
        fixedUnitPrice: fixed,
      },
    };
  };

  const syncCart = (backendItems) => {
    // Only update state from backend if no more pending optimistic updates
    if (pendingRequestsRef.current === 0) {
      setCart(normalizeBackendCart(backendItems));
    }
  };

  // `fresh` bypasses the short-lived /cart cache and any in-flight request,
  // e.g. right after the server swapped cart lines to another outlet.
  const fetchCart = async (options) => {
    const fresh = Boolean(options && options.fresh === true);
    if (isAuthenticated) {
      setLoading(true);
      try {
        const response = await customerApi.getCart({ forceRefresh: fresh });
        setCart(normalizeBackendCart(response.data?.result?.items));
      } catch (error) {
        console.error("Failed to fetch cart from backend", error);
      } finally {
        setLoading(false);
      }
    }
  };

  // Fetch cart from backend on mount or authentication change
  useEffect(() => {
    if (isAuthenticated) {
      // Cancel any pending guest-mode write that could otherwise overwrite
      // the authenticated state with stale guest data after login.
      clearTimeout(lsDebounceRef.current);
      // The legacy guest cart is no longer authoritative for this user; drop
      // it so a future logout doesn't resurface another account's items.
      removeStorage(STORAGE_KEYS.CART);
      fetchCart();
    } else {
      setCart(loadGuestCart());
    }
  }, [isAuthenticated]);

  // Save local cart to localStorage (fallback/guest mode) — debounced to 300 ms
  useEffect(() => {
    if (isAuthenticated) return;           // backend is source of truth

    clearTimeout(lsDebounceRef.current);
    lsDebounceRef.current = setTimeout(() => {
      setJSON(STORAGE_KEYS.CART, cart);
    }, 300);

    return () => {
      if (isAuthenticated) return;
      // Flush on unmount — no data loss
      clearTimeout(lsDebounceRef.current);
      setJSON(STORAGE_KEYS.CART, cart);
    };
  }, [cart, isAuthenticated]);

  const addToCart = async (product) => {
    const variantSku = String(product?.variantSku || product?.variantName || "").trim();
    const id = String(product?.id || product?._id || "").trim();
    if (!id) return;
    const blockReason = getAddToCartBlockReason(product, variantSku);
    if (blockReason) {
      toast.error(blockReason);
      return;
    }
    trackAddToCart(product);
    const key = `${id}::${variantSku || ""}`;
    const { price, salePrice, variantName } = resolveVariantPricing(product, variantSku);

    // Optimistic UI update for instant feedback
    setCart((prev) => {
      const existingIndex = prev.findIndex(
        (item) =>
          `${item.id || item._id}::${String(item.variantSku || "").trim()}` === key ||
          (!variantSku && String(item.id || item._id) === id),
      );
      if (existingIndex > -1) {
        return prev.map((item, idx) =>
          idx === existingIndex
            ? { ...item, quantity: (Number(item.quantity) || 0) + 1 }
            : item,
        );
      }

      return [
        ...prev,
        {
          ...product,
          id,
          _id: id,
          variantSku,
          variantName,
          price,
          salePrice,
          quantity: 1,
          image: product?.image || product?.mainImage,
        },
      ];
    });

    if (isAuthenticated) {
      pendingRequestsRef.current += 1;
      try {
        const response = await customerApi.addToCart({
          productId: id,
          variantSku,
          quantity: 1,
        });
        pendingRequestsRef.current -= 1;
        await syncCart(response.data?.result?.items);
      } catch (error) {
        pendingRequestsRef.current -= 1;
        console.error("Error adding to cart on backend", error);
        // Re-fetch entire cart to ensure consistency on error
        if (pendingRequestsRef.current === 0) {
          await fetchCart();
        }
      }
    }
  };

  const removeFromCart = async (productId, variantSku = "") => {
    const pId = String(productId || "").trim();
    const normalizedVariantSku = String(variantSku || "").trim();
    const key = `${pId}::${normalizedVariantSku || ""}`;

    // Optimistic update
    setCart((prev) =>
      prev.filter((item) => {
        if (normalizedVariantSku) {
          return `${item.id || item._id}::${String(item.variantSku || "").trim()}` !== key;
        }
        return String(item.id || item._id) !== pId;
      }),
    );

    if (isAuthenticated) {
      pendingRequestsRef.current += 1;
      try {
        const response = await customerApi.removeFromCart(
          pId,
          normalizedVariantSku,
        );
        pendingRequestsRef.current -= 1;
        await syncCart(response.data?.result?.items);
      } catch (error) {
        pendingRequestsRef.current -= 1;
        console.error("Error removing from cart on backend", error);
        if (pendingRequestsRef.current === 0) {
          await fetchCart();
        }
      }
    }
  };

  const updateQuantity = async (productId, deltaOrTarget, variantSku = "") => {
    const pId = String(productId || "").trim();
    const normalizedVariantSku = String(variantSku || "").trim();
    const key = `${pId}::${normalizedVariantSku || ""}`;
    const currentItem = cart.find(
      (item) =>
        `${item.id || item._id}::${String(item.variantSku || "").trim()}` === key ||
        (!normalizedVariantSku && String(item.id || item._id) === pId),
    );
    if (!currentItem) return;

    const actualVariantSku = currentItem.variantSku || normalizedVariantSku;
    const itemKey = `${pId}::${String(actualVariantSku || "").trim()}`;

    // Support both delta (+1, -1) and direct target quantity (e.g. qty + 1 from components passing absolute quantity)
    let newQty;
    if (deltaOrTarget === 1 || deltaOrTarget === -1) {
      newQty = Math.max(0, (Number(currentItem.quantity) || 0) + deltaOrTarget);
    } else {
      newQty = Math.max(0, Number(deltaOrTarget) || 0);
    }

    if (newQty === 0) {
      removeFromCart(pId, actualVariantSku);
      return;
    }

    // Optimistic update
    setCart((prev) =>
      prev.map((item) => {
        if (
          `${item.id || item._id}::${String(item.variantSku || "").trim()}` === itemKey ||
          (!actualVariantSku && String(item.id || item._id) === pId)
        ) {
          return { ...item, quantity: newQty };
        }
        return item;
      }),
    );

    if (isAuthenticated) {
      pendingRequestsRef.current += 1;
      try {
        const response = await customerApi.updateCartQuantity({
          productId: pId,
          quantity: newQty,
          variantSku: actualVariantSku,
        });
        pendingRequestsRef.current -= 1;
        await syncCart(response.data?.result?.items);
      } catch (error) {
        pendingRequestsRef.current -= 1;
        console.error("Error updating quantity on backend", error);
        if (pendingRequestsRef.current === 0) {
          await fetchCart();
        }
      }
    }
  };

  const clearCart = async () => {
    if (isAuthenticated) {
      try {
        await customerApi.clearCart();
        setCart([]);
      } catch (error) {
        console.error("Error clearing cart on backend", error);
      }
    } else {
      setCart([]);
    }
  };

  const cartTotal = cart.reduce((total, item) => {
    const qty = Number(item.quantity || 0);
    const { unitPrice } = resolveItemEffectivePrice(item, qty);
    return total + unitPrice * qty;
  }, 0);
  const cartCount = cart.reduce((total, item) => total + (Number(item.quantity) || 0), 0);

  const cartValue = useMemo(() => ({
    cart,
    addToCart,
    removeFromCart,
    updateQuantity,
    clearCart,
    cartTotal,
    cartCount,
    loading,
    resolveItemEffectivePrice,
    refreshCart: fetchCart,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [cart, cartTotal, cartCount, loading]);

  return (
    <CartContext.Provider value={cartValue}>
      {children}
    </CartContext.Provider>
  );
};
