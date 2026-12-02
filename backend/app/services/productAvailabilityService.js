/**
 * Can a customer buy this product / variant right now? (ON/OFF switches + stock)
 *
 * Rules
 *  - Product switch OFF            -> not buyable ("Arriving Shortly").
 *  - Variant switch OFF            -> that variant is not buyable (shown grey).
 *  - stockMode "quantity" (default) -> stock must be > 0 as well.
 *  - stockMode "toggle"             -> stock is ignored; only the switches count.
 *
 * Fields missing on older documents are treated as ON / "quantity", so
 * products saved before these fields existed behave exactly as before.
 *
 * Store open/closed and product time-slots are checked elsewhere.
 */

export const STOCK_MODES = ["quantity", "toggle"];

export const isProductSwitchOn = (product) => product?.isAvailable !== false;
export const isVariantSwitchOn = (variant) => variant?.isAvailable !== false;
export const tracksStock = (product) => product?.stockMode !== "toggle";

const variantsOf = (product) => (Array.isArray(product?.variants) ? product.variants : []);

export function findVariant(product, variantSku) {
  const sku = String(variantSku || "").trim();
  if (!sku) return null;
  const variants = variantsOf(product);
  // The app keys a variant by SKU, falling back to its name when it has none.
  return (
    variants.find((v) => String(v?.sku || "").trim() === sku) ||
    variants.find((v) => !v?.sku && String(v?.name || "").trim() === sku) ||
    null
  );
}

/** Buyable check for one product line. Returns { ok, reason }. */
export function checkPurchasable(product, variantSku = "", quantity = 0) {
  if (!product) return { ok: false, reason: "Product not found" };
  if (!isProductSwitchOn(product)) return { ok: false, reason: "Arriving shortly" };

  const sku = String(variantSku || "").trim();
  const variant = sku ? findVariant(product, sku) : null;
  if (sku && !variant) return { ok: false, reason: "This option is no longer available" };
  if (variant && !isVariantSwitchOn(variant)) {
    return { ok: false, reason: `${variant.name || "This option"} is currently unavailable` };
  }

  if (tracksStock(product)) {
    const need = Math.max(Number(quantity) || 0, 0);
    const stock = Number(variant ? variant.stock : product.stock) || 0;
    if (stock <= 0) return { ok: false, reason: "Arriving shortly" };
    if (need > 0 && stock < need) return { ok: false, reason: `Only ${stock} left in stock` };
  }
  return { ok: true, reason: "" };
}

/**
 * After a variant switch changes: all variants OFF -> product OFF;
 * product OFF and a variant turned ON -> product ON.
 * Mutates and returns the product's isAvailable value.
 */
export function syncProductSwitchWithVariants(product, { variantTurnedOn = false } = {}) {
  const variants = variantsOf(product);
  if (!variants.length) return product.isAvailable !== false;
  const anyOn = variants.some(isVariantSwitchOn);
  if (!anyOn) product.isAvailable = false;
  else if (variantTurnedOn) product.isAvailable = true;
  return product.isAvailable !== false;
}
