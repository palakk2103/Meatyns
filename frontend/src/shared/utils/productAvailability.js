// Same rules as backend/app/services/productAvailabilityService.js — keep in sync.
//
//  - Product switch OFF            -> "Arriving Shortly" (cannot add to cart)
//  - Variant switch OFF            -> that variant is shown grey and cannot be picked
//  - stockMode "quantity" (default) -> stock must be > 0 as well
//  - stockMode "toggle"             -> stock is ignored; only the switches count
// Missing fields (older data) count as ON / "quantity".

export const ARRIVING_SHORTLY = "Arriving Shortly";

const variantsOf = (product) => (Array.isArray(product?.variants) ? product.variants : []);

export const tracksStock = (product) => product?.stockMode !== "toggle";

/** Stock as sent by the API; undefined when the response did not include it. */
const stockOf = (entity) => {
  if (entity?.stock === undefined || entity?.stock === null) return undefined;
  const n = Number(entity.stock);
  return Number.isFinite(n) ? n : undefined;
};

export function isVariantBuyable(product, variant) {
  if (!variant) return false;
  if (product?.isAvailable === false || variant.isAvailable === false) return false;
  if (!tracksStock(product)) return true;
  const stock = stockOf(variant);
  return stock === undefined ? true : stock > 0;
}

/** Can any version of this product be added to the cart? */
export function isProductBuyable(product) {
  if (!product || product.isAvailable === false) return false;
  const variants = variantsOf(product);
  if (variants.length) return variants.some((v) => isVariantBuyable(product, v));
  if (!tracksStock(product)) return true;
  const stock = stockOf(product);
  return stock === undefined ? true : stock > 0;
}

/** First variant a customer can buy (or null). */
export function firstBuyableVariant(product) {
  return variantsOf(product).find((v) => isVariantBuyable(product, v)) || null;
}
