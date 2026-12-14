import { normalizeServiceRadiusKm } from "./customerVisibilityService.js";
import { getThirdPartyDeliveryFee } from "./thirdPartyDelivery/thirdPartyQuoteService.js";
import mongoose from "mongoose";
import Seller from "../models/seller.js";
import Category from "../models/category.js";
import { distanceMeters } from "../utils/geoUtils.js";
import { getSellerCurrentOpenStatus } from "./storeStatusService.js";
import { getDeliveryDistanceKm } from "./mapsRouteService.js";
import {
  HANDLING_FEE_STRATEGY,
  isWalletRedemptionReducesPayableEnabled,
  isServerSideCouponEngineEnabled,
} from "../constants/finance.js";
import {
  calculateHandlingFee,
  generateOrderPaymentBreakdown,
  hydrateOrderItems,
} from "./finance/pricingService.js";
import { computeOrderDiscount } from "./finance/couponService.js";
import { getOrCreateFinanceSettings } from "./finance/financeSettingsService.js";
import { validateCustomerDealLimit } from "./flashDealService.js";
import { resolveDeliveryZoneForLocation } from "./deliveryZoneService.js";
import {
  resolveSelectedSellerForCustomer,
  findItemsOutsideSeller,
} from "./customerVisibilityService.js";

function normalizeLocation(location = null) {
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return null;
  }
  return { lat, lng };
}

export function groupHydratedItemsBySeller(hydratedItems = []) {
  const grouped = new Map();
  for (const item of hydratedItems) {
    const sellerId = String(item?.sellerId || "");
    if (!sellerId) {
      const err = new Error("Unable to resolve seller for one or more checkout items");
      err.statusCode = 400;
      throw err;
    }
    if (!grouped.has(sellerId)) {
      grouped.set(sellerId, []);
    }
    grouped.get(sellerId).push(item);
  }
  return grouped;
}

async function computeDistanceKmForSeller({ sellerId, addressLocation, session = null, isSelectedSeller = false }) {
  const query = Seller.findById(sellerId)
    .select("location serviceRadius shopName city address locality pincode isOnline isManualOverride adminClosed storeHours holidays isActive applicationStatus")
    .lean();
  if (session) query.session(session);
  const seller = await query;
  if (!seller) {
    const err = new Error("Seller not found");
    err.statusCode = 404;
    throw err;
  }

  if (!getSellerCurrentOpenStatus(seller)) {
    const err = new Error(
      seller.adminClosed
        ? `${seller.shopName || "This store"} is temporarily closed. Please remove its items from your cart or try again later.`
        : `${seller.shopName || "Store"} is currently closed and not accepting new orders.`,
    );
    err.statusCode = 400;
    throw err;
  }

  const normalizedLocation = normalizeLocation(addressLocation);
  if (!normalizedLocation) return { distanceKm: 0, zone: null, sellerCity: seller.city || null, shopName: seller.shopName || null, shopLocation: [seller.address, seller.locality, seller.city, seller.pincode].filter(Boolean).join(", ") || null };

  // Validate polygon delivery zone serviceability
  const zoneResolution = await resolveDeliveryZoneForLocation(normalizedLocation);
  if (!zoneResolution.isServiceable) {
    const err = new Error(
      zoneResolution.reason || "Delivery is not available at your location. Address is outside all active delivery zones."
    );
    err.statusCode = 400;
    throw err;
  }

  const coords = seller?.location?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return { distanceKm: 0, zone: zoneResolution.zone, sellerCity: seller.city || null, shopName: seller.shopName || null, shopLocation: [seller.address, seller.locality, seller.city, seller.pincode].filter(Boolean).join(", ") || null };

  const [sellerLng, sellerLat] = coords;
  const distanceInMeters = distanceMeters(
    normalizedLocation.lat,
    normalizedLocation.lng,
    Number(sellerLat),
    Number(sellerLng),
  );
  // Straight-line distance is kept for the service-radius check below.
  const aerialKm = Number((distanceInMeters / 1000).toFixed(3));

  // Delivery fee is priced on the ROAD distance.
  const distanceKm = await getDeliveryDistanceKm(
    { lat: Number(sellerLat), lng: Number(sellerLng) },
    normalizedLocation,
  );

  // The selected seller is, by construction, the one that serves this customer
  // (nearest covering seller, or nearest overall when none covers them), so the
  // raw radius check must not reject it.
  if (zoneResolution.fallbackToRadius && !isSelectedSeller) {
    const radius = normalizeServiceRadiusKm(seller.serviceRadius);
    if (aerialKm > radius) {
      const err = new Error(
        `${seller.shopName || "Store"} does not deliver to your current location (Distance: ${aerialKm}km, Service Radius: ${radius}km)`,
      );
      err.statusCode = 400;
      throw err;
    }
  }

  return { distanceKm, zone: zoneResolution.zone, sellerCity: seller.city || null, shopName: seller.shopName || null, shopLocation: [seller.address, seller.locality, seller.city, seller.pincode].filter(Boolean).join(", ") || null };
}

function sumField(rows, field) {
  return Number(
    rows.reduce((sum, row) => sum + Number(row?.[field] || 0), 0).toFixed(2),
  );
}

function round2(value) {
  return Number((Number(value || 0)).toFixed(2));
}

function buildAggregateBreakdown(sellerBreakdowns = []) {
  const aggregate = {
    currency: sellerBreakdowns[0]?.currency || "INR",
    productSubtotal: sumField(sellerBreakdowns, "productSubtotal"),
    deliveryFeeCharged: sumField(sellerBreakdowns, "deliveryFeeCharged"),
    handlingFeeCharged: sumField(sellerBreakdowns, "handlingFeeCharged"),
    tipTotal: sumField(sellerBreakdowns, "tipTotal"),
    discountTotal: sumField(sellerBreakdowns, "discountTotal"),
    taxTotal: sumField(sellerBreakdowns, "taxTotal"),
    grandTotal: sumField(sellerBreakdowns, "grandTotal"),
    // Audit Phase 4 (C-1): expose pre-wallet `grossTotal`, the per-checkout
    // `walletAmount` redeemed, and the post-wallet `payableAmount` so the
    // frontend can render the customer-payable line without doing client
    // math. `grandTotal` and `payableAmount` are identical when the flag
    // is on; when the flag is off `payableAmount === grossTotal === grandTotal`.
    grossTotal: sumField(sellerBreakdowns, "grossTotal"),
    walletAmount: sumField(sellerBreakdowns, "walletAmount"),
    payableAmount: sumField(sellerBreakdowns, "payableAmount"),
    sellerPayoutTotal: sumField(sellerBreakdowns, "sellerPayoutTotal"),
    adminProductCommissionTotal: sumField(sellerBreakdowns, "adminProductCommissionTotal"),
    riderPayoutBase: sumField(sellerBreakdowns, "riderPayoutBase"),
    riderPayoutDistance: sumField(sellerBreakdowns, "riderPayoutDistance"),
    riderPayoutBonus: sumField(sellerBreakdowns, "riderPayoutBonus"),
    riderTipAmount: sumField(sellerBreakdowns, "riderTipAmount"),
    riderPayoutTotal: sumField(sellerBreakdowns, "riderPayoutTotal"),
    platformLogisticsMargin: sumField(sellerBreakdowns, "platformLogisticsMargin"),
    platformTotalEarning: sumField(sellerBreakdowns, "platformTotalEarning"),
    codCollectedAmount: sumField(sellerBreakdowns, "codCollectedAmount"),
    codRemittedAmount: sumField(sellerBreakdowns, "codRemittedAmount"),
    codPendingAmount: sumField(sellerBreakdowns, "codPendingAmount"),
    distanceKmActual: sumField(sellerBreakdowns, "distanceKmActual"),
    distanceKmRounded: sumField(sellerBreakdowns, "distanceKmRounded"),
    sellers: sellerBreakdowns.map((row) => ({
      sellerId: row.sellerId,
      shopName: row.sellerName || null,
      shopLocation: row.sellerLocation || null,
    })),
    snapshots: {
      perSeller: sellerBreakdowns.map((row, index) => ({
        index,
        sellerId: row.sellerId,
        snapshots: row.snapshots || {},
      })),
    },
    lineItems: sellerBreakdowns.flatMap((row) =>
      (Array.isArray(row.lineItems) ? row.lineItems : []).map((lineItem) => ({
        ...lineItem,
        sellerId: row.sellerId,
      })),
    ),
  };
  return aggregate;
}

function allocateCheckoutTipToSellerBreakdowns(
  sellerBreakdownEntries = [],
  totalTipAmount = 0,
) {
  const normalizedTip = round2(totalTipAmount);
  if (!Number.isFinite(normalizedTip) || normalizedTip <= 0 || sellerBreakdownEntries.length === 0) {
    return;
  }

  const totalBase = sellerBreakdownEntries.reduce(
    (sum, entry) => sum + Number(entry?.breakdown?.grandTotal || 0),
    0,
  );

  let allocatedSoFar = 0;
  sellerBreakdownEntries.forEach((entry, index) => {
    const breakdown = entry?.breakdown;
    if (!breakdown) return;

    let allocatedTip = 0;
    if (index === sellerBreakdownEntries.length - 1) {
      allocatedTip = round2(normalizedTip - allocatedSoFar);
    } else if (totalBase > 0) {
      allocatedTip = round2(
        (Number(breakdown.grandTotal || 0) / totalBase) * normalizedTip,
      );
      allocatedSoFar = round2(allocatedSoFar + allocatedTip);
    }

    breakdown.tipTotal = round2(Number(breakdown.tipTotal || 0) + allocatedTip);
    breakdown.riderTipAmount = round2(
      Number(breakdown.riderTipAmount || 0) + allocatedTip,
    );
    breakdown.riderPayoutTotal = round2(
      Number(breakdown.riderPayoutTotal || 0) + allocatedTip,
    );
    breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) + allocatedTip);
  });
}

async function computeGlobalHandlingFeeForCheckout(hydratedItems = [], { session = null } = {}) {
  const headerIds = Array.from(
    new Set(
      hydratedItems
        .map((item) => String(item?.headerCategoryId || "").trim())
        .filter((id) => id && id !== "undefined" && id !== "null"),
    ),
  );
  if (headerIds.length === 0) {
    return {
      handlingFeeCharged: 0,
      handlingCategoryUsed: null,
    };
  }

  const categoryQuery = Category.find({ _id: { $in: headerIds } })
    .select("_id name handlingFees handlingFeeType handlingFeeValue")
    .lean();
  if (session) categoryQuery.session(session);
  const categories = await categoryQuery;
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));

  const handling = calculateHandlingFee(hydratedItems, {
    handlingFeeStrategy: HANDLING_FEE_STRATEGY.HIGHEST_CATEGORY_FEE,
    categoryById,
  });

  return {
    handlingFeeCharged: Number(handling.handlingFeeCharged || 0),
    handlingCategoryUsed: handling.handlingCategoryUsed || null,
  };
}

function applyGlobalHandlingFeeToSellerBreakdowns(
  sellerBreakdownEntries = [],
  globalHandling = { handlingFeeCharged: 0, handlingCategoryUsed: null },
) {
  const fee = Number(globalHandling?.handlingFeeCharged || 0);
  if (!Number.isFinite(fee) || fee <= 0 || sellerBreakdownEntries.length === 0) return;

  const usedHeaderId = String(globalHandling?.handlingCategoryUsed?.headerCategoryId || "");
  let chosenSellerId = null;
  if (usedHeaderId) {
    for (const entry of sellerBreakdownEntries) {
      const entryItems = Array.isArray(entry?.items) ? entry.items : [];
      if (entryItems.some((item) => String(item?.headerCategoryId || "") === usedHeaderId)) {
        chosenSellerId = entry.sellerId;
        break;
      }
    }
  }
  if (!chosenSellerId) {
    chosenSellerId = sellerBreakdownEntries[0]?.sellerId || null;
  }

  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;

    const shouldCharge = chosenSellerId && entry.sellerId === chosenSellerId;
    const handlingFeeCharged = shouldCharge ? fee : 0;

    breakdown.handlingFeeCharged = handlingFeeCharged;
    breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
      ? breakdown.snapshots
      : {};
    breakdown.snapshots.handlingFeeStrategy = HANDLING_FEE_STRATEGY.HIGHEST_CATEGORY_FEE;
    breakdown.snapshots.handlingCategoryUsed = shouldCharge
      ? globalHandling.handlingCategoryUsed || {}
      : {};

    const productSubtotal = Number(breakdown.productSubtotal || 0);
    const deliveryFeeCharged = Number(breakdown.deliveryFeeCharged || 0);
    const discountTotal = Number(breakdown.discountTotal || 0);
    const taxTotal = Number(breakdown.taxTotal || 0);
    const riderPayoutTotal = Number(breakdown.riderPayoutTotal || 0);
    const adminProductCommissionTotal = Number(breakdown.adminProductCommissionTotal || 0);

    // Audit Phase 4 (C-1): handling-fee re-compute resets grandTotal to the
    // pre-tip, pre-wallet value. Wallet allocation is applied later (after
    // `allocateCheckoutTipToSellerBreakdowns`) by
    // `applyWalletAllocationToSellerBreakdowns` so it can clamp against the
    // full payable (gross + tip), matching the frontend's clamp.
    const grossTotal = round2(
      productSubtotal + deliveryFeeCharged + handlingFeeCharged - discountTotal + taxTotal,
    );

    breakdown.grossTotal = grossTotal;
    breakdown.grandTotal = grossTotal;
    breakdown.payableAmount = grossTotal;
    breakdown.walletAmount = 0;
    breakdown.platformLogisticsMargin = round2(
      deliveryFeeCharged + handlingFeeCharged - riderPayoutTotal,
    );
    breakdown.platformTotalEarning = round2(
      adminProductCommissionTotal + breakdown.platformLogisticsMargin,
    );
  }
}

// Audit Phase 5 (H-6): when the server-side coupon engine returns
// `freeDelivery: true`, zero out the customer-facing delivery fee on
// every seller breakdown. The rider keeps their full payout (the
// platform absorbs the campaign cost), so we only adjust
// `deliveryFeeCharged`, `grossTotal`, `grandTotal`, `payableAmount`,
// and `platformLogisticsMargin`. Runs AFTER handling-fee allocation
// (so `grossTotal` exists) and BEFORE tip/wallet allocation (so they
// allocate against the post-rebate grandTotal).
export function applyFreeDeliveryToSellerBreakdowns(
  sellerBreakdownEntries = [],
  { keepCitySlabFees = false } = {},
) {
  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;
    // City distance-slab charges (e.g. Kolhapur Normal/Scheduled) are always
    // payable on top of the product total; only a free-delivery coupon waives them.
    if (keepCitySlabFees && breakdown.snapshots?.deliveryFeeBreakdown?.citySlabApplied) {
      breakdown.snapshots.freeDeliveryRebate = 0;
      continue;
    }
    const oldDeliveryFee = round2(Number(breakdown.deliveryFeeCharged || 0));
    if (oldDeliveryFee <= 0) {
      breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
        ? breakdown.snapshots
        : {};
      breakdown.snapshots.freeDeliveryRebate = 0;
      continue;
    }

    const expressSurcharge = round2(
      Number(
        breakdown.snapshots?.deliveryFeeBreakdown?.expressSurcharge ||
        breakdown.expressSurcharge ||
        0
      )
    );

    // If customer selected EXPRESS, free delivery waives the base standard fee,
    // but the extra express surcharge remains payable by the customer!
    const isExpress = breakdown.deliveryMethod === "EXPRESS" || expressSurcharge > 0;
    const remainingCharge = isExpress ? expressSurcharge : 0;
    const rebateAmount = round2(Math.max(0, oldDeliveryFee - remainingCharge));

    breakdown.deliveryFeeCharged = remainingCharge;
    breakdown.grossTotal = round2(Number(breakdown.grossTotal || 0) - rebateAmount);
    breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) - rebateAmount);
    breakdown.payableAmount = breakdown.grandTotal;

    const handlingFeeCharged = Number(breakdown.handlingFeeCharged || 0);
    const riderPayoutTotal = Number(breakdown.riderPayoutTotal || 0);
    const adminProductCommissionTotal = Number(breakdown.adminProductCommissionTotal || 0);
    // Platform absorbs the rebate on the base delivery fee
    breakdown.platformLogisticsMargin = round2(handlingFeeCharged + remainingCharge - riderPayoutTotal);
    breakdown.platformTotalEarning = round2(
      adminProductCommissionTotal + breakdown.platformLogisticsMargin,
    );
    breakdown.snapshots = breakdown.snapshots && typeof breakdown.snapshots === "object"
      ? breakdown.snapshots
      : {};
    breakdown.snapshots.freeDeliveryRebate = rebateAmount;
  }
}

// Audit Phase 4 (C-1): allocate the checkout-group-level walletAmount
// across sellers proportionately by their post-tip grandTotal, then
// subtract it from each seller's grandTotal. Runs AFTER tip allocation
// so the clamp ceiling matches the frontend's clamp.
//
// When the flag is off, this is a no-op — `breakdown.walletAmount` stays
// at 0 and `grandTotal` is the legacy pre-wallet amount.
function applyWalletAllocationToSellerBreakdowns(
  sellerBreakdownEntries = [],
  totalWalletAmount = 0,
) {
  if (!isWalletRedemptionReducesPayableEnabled()) return;

  const normalizedWallet = round2(totalWalletAmount);
  if (!Number.isFinite(normalizedWallet) || normalizedWallet <= 0 || sellerBreakdownEntries.length === 0) {
    return;
  }

  const totalBase = sellerBreakdownEntries.reduce(
    (sum, entry) => sum + Number(entry?.breakdown?.grandTotal || 0),
    0,
  );
  const cappedWallet = Math.min(normalizedWallet, round2(totalBase));
  if (cappedWallet <= 0) return;

  let allocatedSoFar = 0;
  sellerBreakdownEntries.forEach((entry, index) => {
    const breakdown = entry?.breakdown;
    if (!breakdown) return;

    const grandTotal = Number(breakdown.grandTotal || 0);
    let allocation;
    if (index === sellerBreakdownEntries.length - 1) {
      allocation = round2(cappedWallet - allocatedSoFar);
    } else if (totalBase > 0) {
      allocation = round2((grandTotal / totalBase) * cappedWallet);
      allocatedSoFar = round2(allocatedSoFar + allocation);
    } else {
      allocation = 0;
    }
    allocation = Math.max(0, Math.min(allocation, grandTotal));

    breakdown.walletAmount = round2(Number(breakdown.walletAmount || 0) + allocation);
    breakdown.grandTotal = round2(grandTotal - allocation);
    breakdown.payableAmount = breakdown.grandTotal;
  });
}

// TEMPORARY (payment testing): a cart made up only of ₹1 products pays no
// delivery charge. Any costlier item in the cart brings the normal charge back.
// Remove this, and its use below, once the online payment test is done.
const PAYMENT_TEST_MAX_UNIT_PRICE = 1;

function isPaymentTestCart(hydratedItems = []) {
  return hydratedItems.every((item) => {
    const price = Number(item?.price);
    return price > 0 && price <= PAYMENT_TEST_MAX_UNIT_PRICE;
  });
}

function waiveDeliveryFeeForPaymentTest(sellerBreakdownEntries = []) {
  for (const { breakdown } of sellerBreakdownEntries) {
    const fee = round2(Number(breakdown.deliveryFeeCharged || 0));
    breakdown.deliveryFeeCharged = 0;
    breakdown.grossTotal = round2(Number(breakdown.grossTotal || 0) - fee);
    breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) - fee);
    breakdown.payableAmount = breakdown.grandTotal;
    breakdown.platformLogisticsMargin = round2(Number(breakdown.platformLogisticsMargin || 0) - fee);
    breakdown.platformTotalEarning = round2(Number(breakdown.platformTotalEarning || 0) - fee);
  }
}

/**
 * Third-party city: charge the partner's quote instead of our km / slab fee.
 * No rider of ours delivers, so there is no rider pay; the partner's fare is
 * the logistics cost.
 */
function applyThirdPartyFee(breakdown, quote) {
  const oldFee = round2(Number(breakdown.deliveryFeeCharged || 0));
  const fee = quote.fee == null ? oldFee : round2(quote.fee);
  const diff = round2(fee - oldFee);
  const cost = quote.providerFare == null ? fee : round2(quote.providerFare);

  breakdown.deliveryFeeCharged = fee;
  breakdown.grossTotal = round2(Number(breakdown.grossTotal || 0) + diff);
  breakdown.grandTotal = round2(Number(breakdown.grandTotal || 0) + diff);
  breakdown.payableAmount = breakdown.grandTotal;
  breakdown.riderPayoutBase = 0;
  breakdown.riderPayoutDistance = 0;
  breakdown.riderPayoutBonus = 0;
  breakdown.riderPayoutTotal = round2(Number(breakdown.riderTipAmount || 0));
  breakdown.platformLogisticsMargin = round2(
    fee + Number(breakdown.handlingFeeCharged || 0) - cost,
  );
  breakdown.platformTotalEarning = round2(
    Number(breakdown.adminProductCommissionTotal || 0) + breakdown.platformLogisticsMargin,
  );
  breakdown.snapshots = {
    ...(breakdown.snapshots || {}),
    deliveryFeeBreakdown: {
      finalDeliveryFee: fee,
      thirdParty: true,
      providerFare: quote.providerFare,
      citySlabApplied: false,
    },
  };
}

export async function buildCheckoutPricingSnapshot({
  orderItems = [],
  address = {},
  tipAmount = 0,
  discountTotal = 0,
  // Audit Phase 4 (C-1): checkout-group-level wallet redemption. Split
  // proportionately to each seller using the subtotal ratio (same rule
  // already used for discount distribution above). Passed through to
  // `generateOrderPaymentBreakdown` which subtracts it from grandTotal
  // when `WALLET_REDEMPTION_REDUCES_PAYABLE` is on. Defaults to 0 so the
  // preview path (which doesn't know walletAmount yet) and existing
  // callers are unaffected.
  walletAmount = 0,
  // Audit Phase 5 (C-2, H-6, H-7): when `SERVER_SIDE_COUPON_ENGINE` is
  // on and a coupon code/id is provided here, the discount is recomputed
  // server-side from the hydrated cart (the `discountTotal` argument is
  // IGNORED to prevent client tampering). `freeDelivery` coupons zero
  // out each seller's `deliveryFeeCharged`. The `couponSnapshot`
  // produced by `computeOrderDiscount` is returned alongside the
  // aggregate breakdown so the placement service can persist it on
  // every Order document for audit and per-user usage counting.
  couponCode = null,
  couponId = null,
  customerId = null,
  deliveryMethod = "NORMAL",
  session = null,
}) {
  const hydratedItems = await hydrateOrderItems(orderItems, {
    session,
    enforceServerPricing: true,
  });
  if (!hydratedItems.length) {
    const err = new Error("Cannot checkout with empty cart");
    err.statusCode = 400;
    throw err;
  }

  if (customerId) {
    for (const item of hydratedItems) {
      await validateCustomerDealLimit({
        customerId,
        productId: item.productId,
        requestedQty: item.quantity,
        session,
      });
    }
  }

  // Audit Phase 5 (C-2): when the flag is ON, route discount through
  // the centralized engine. The client-supplied `discountTotal` is
  // discarded in favour of the server-computed amount so customers
  // cannot self-credit themselves a discount by editing the payload.
  // When the flag is OFF, the legacy client-trust path is preserved
  // bit-for-bit so rollback is an env flip.
  // Never trust a client-supplied discount: the only discount source is a
  // coupon validated server-side below.
  void discountTotal;
  let effectiveDiscount = 0;
  let resolvedCouponSnapshot = null;
  let resolvedCoupon = null;
  let applyFreeDelivery = false;
  if (couponCode || couponId) {
    const couponResult = await computeOrderDiscount({
      couponCode,
      couponId,
      customerId,
      hydratedItems,
      session,
    });
    if (couponResult) {
      effectiveDiscount = round2(couponResult.discountAmount);
      resolvedCouponSnapshot = couponResult.couponSnapshot;
      resolvedCoupon = couponResult.coupon;
      applyFreeDelivery = !!couponResult.freeDelivery;
    }
  }

  const itemsBySeller = groupHydratedItemsBySeller(hydratedItems);
  const sellerIds = Array.from(itemsBySeller.keys()).sort((a, b) => a.localeCompare(b));

  // One customer location is served by exactly ONE seller. Validate on the
  // backend (never trust the client) that the whole cart belongs to it.
  let selectedSellerId = null;
  const checkoutLocation = normalizeLocation(address?.location);
  if (checkoutLocation) {
    const selected = await resolveSelectedSellerForCustomer(
      checkoutLocation.lat,
      checkoutLocation.lng,
    );
    if (!selected) {
      const err = new Error(
        "We don't deliver to this location yet. Please choose an address within a Meatyns outlet's delivery range.",
      );
      err.statusCode = 400;
      err.code = "LOCATION_NOT_SERVICEABLE";
      throw err;
    }
    {
      selectedSellerId = selected.sellerId;
      const foreign = sellerIds.filter((id) => id !== selectedSellerId);
      if (foreign.length > 0) {
        const unavailableItems = await findItemsOutsideSeller(hydratedItems, selectedSellerId);
        const names = unavailableItems.map((i) => i.name).join(", ");
        const err = new Error(
          `${names} ${unavailableItems.length > 1 ? "are" : "is"} not available for your delivery location. Please remove ${unavailableItems.length > 1 ? "them" : "it"} from your cart to continue.`,
        );
        err.statusCode = 409;
        err.code = "CART_SELLER_MISMATCH";
        err.unavailableItems = unavailableItems;
        err.selectedSellerId = selectedSellerId;
        throw err;
      }
    }
  }
  const sellerBreakdownEntries = [];
  const isPaymentTest = isPaymentTestCart(hydratedItems);

  const globalHandling = await computeGlobalHandlingFeeForCheckout(hydratedItems, { session });

  // Pre-compute each seller's subtotal for proportional discount/wallet distribution
  const sellerSubtotals = new Map();
  let totalSubtotal = 0;
  for (const sellerId of sellerIds) {
    const items = itemsBySeller.get(sellerId) || [];
    const subtotal = items.reduce((sum, item) => sum + (item.price || 0) * (item.quantity || 1), 0);
    sellerSubtotals.set(sellerId, subtotal);
    totalSubtotal += subtotal;
  }

  const financeSettings = await getOrCreateFinanceSettings({ session });

  for (const sellerId of sellerIds) {
    const sellerItems = itemsBySeller.get(sellerId) || [];
    const distanceResult = await computeDistanceKmForSeller({
      sellerId,
      addressLocation: address?.location,
      session,
      isSelectedSeller: sellerId === selectedSellerId,
    });
    const distanceKm = typeof distanceResult === "number" ? distanceResult : distanceResult.distanceKm;
    const zone = typeof distanceResult === "object" ? distanceResult.zone : null;
    const sellerCity = typeof distanceResult === "object" ? distanceResult.sellerCity : null;
    const sellerShopName = typeof distanceResult === "object" ? distanceResult.shopName : null;
    const sellerShopLocation = typeof distanceResult === "object" ? distanceResult.shopLocation : null;

    if (!isPaymentTest && zone?.minOrderValue != null && totalSubtotal < Number(zone.minOrderValue)) {
      const err = new Error(
        `Minimum order value for ${zone.name} is ₹${zone.minOrderValue}. Please add more items to proceed.`
      );
      err.statusCode = 400;
      throw err;
    }

    // Distribute discount proportionally by seller subtotal
    const sellerRatio = totalSubtotal > 0 ? (sellerSubtotals.get(sellerId) || 0) / totalSubtotal : 1 / sellerIds.length;
    const sellerDiscount = round2(effectiveDiscount * sellerRatio);
    // Per-seller wallet allocation is applied LAST (after tip) by
    // `applyWalletAllocationToSellerBreakdowns` so it can clamp against
    // the post-tip grandTotal — matching the customer-facing clamp on the
    // frontend. We deliberately do NOT pass walletAmount through here.
    const breakdown = await generateOrderPaymentBreakdown({
      preHydratedItems: sellerItems,
      distanceKm,
      discountTotal: sellerDiscount,
      taxTotal: 0,
      deliveryMethod,
      deliverySettings: financeSettings,
      session,
      zone,
      sellerCity,
    });
    const thirdParty = await getThirdPartyDeliveryFee({
      sellerId,
      location: normalizeLocation(address?.location),
      address,
    });
    sellerBreakdownEntries.push({
      sellerId,
      thirdParty,
      distanceKm,
      zone: zone ? { id: zone._id, name: zone.name, priority: zone.priority } : null,
      items: sellerItems,
      breakdown: {
        ...breakdown,
        sellerId,
        sellerName: sellerShopName,
        sellerLocation: sellerShopLocation,
      },
    });
  }

  applyGlobalHandlingFeeToSellerBreakdowns(sellerBreakdownEntries, globalHandling);
  // Audit Phase 5 (H-6) & Stage 3: free-delivery rebate must run AFTER handling
  // (so `grossTotal` is final on the delivery axis) and BEFORE tip /
  // wallet allocation (so they clamp against the post-rebate grandTotal,
  // matching the frontend math).
  // Free delivery now comes only from a free-delivery coupon; the old
  // cart-value threshold and minimum-order rules are no longer applied.
  // Runs after handling fees so the margin below stays correct.
  for (const entry of sellerBreakdownEntries) {
    if (entry.thirdParty) applyThirdPartyFee(entry.breakdown, entry.thirdParty);
  }
  // Third-party delivery is always payable: no free-delivery coupon on it.
  const freeDeliveryEntries = sellerBreakdownEntries.filter((entry) => !entry.thirdParty);
  if (freeDeliveryEntries.length === 0) applyFreeDelivery = false;
  if (applyFreeDelivery) {
    applyFreeDeliveryToSellerBreakdowns(freeDeliveryEntries, {
      keepCitySlabFees: false,
    });
  }
  if (isPaymentTest) waiveDeliveryFeeForPaymentTest(sellerBreakdownEntries);
  // No tip on third-party orders: there is no rider of ours to receive it.
  const ownEntries = sellerBreakdownEntries.filter((entry) => !entry.thirdParty);
  if (ownEntries.length) allocateCheckoutTipToSellerBreakdowns(ownEntries, tipAmount);
  // Audit Phase 4 (C-1): subtract wallet redemption from each seller's
  // grandTotal proportionate to their share. No-op when the flag is off.
  applyWalletAllocationToSellerBreakdowns(sellerBreakdownEntries, walletAmount);

  // Final consistency pass: every breakdown should expose a `payableAmount`
  // that equals its `grandTotal`. The tip-allocation step does not touch
  // `payableAmount`, and the wallet-allocation step is a no-op when the
  // flag is off or walletAmount is 0 — so we normalise here so the field
  // is always reliable for consumers (frontend uses it for the
  // "Slide to Pay" line; admin dashboards use it for reconciliation).
  for (const entry of sellerBreakdownEntries) {
    const breakdown = entry?.breakdown;
    if (!breakdown) continue;
    breakdown.payableAmount = round2(Number(breakdown.grandTotal || 0));
  }

  const aggregateBreakdown = buildAggregateBreakdown(
    sellerBreakdownEntries.map((entry) => entry.breakdown),
  );
  const citySlabFeeKept = !applyFreeDelivery && sellerBreakdownEntries.some(
    (entry) => entry?.breakdown?.snapshots?.deliveryFeeBreakdown?.citySlabApplied,
  );
  aggregateBreakdown.isFreeDeliveryApplied =
    Boolean(applyFreeDelivery) && !citySlabFeeKept;
  // True when a city distance-slab charge (Normal/Scheduled) is in the bill.
  aggregateBreakdown.citySlabApplied =
    Number(aggregateBreakdown.deliveryFeeCharged || 0) > 0 &&
    sellerBreakdownEntries.some(
      (entry) => entry?.breakdown?.snapshots?.deliveryFeeBreakdown?.citySlabApplied,
    );
  aggregateBreakdown.deliveryMethod = deliveryMethod;
  // Lets the app hide the rider tip and the per-km line.
  aggregateBreakdown.thirdPartyDelivery = ownEntries.length === 0;

  return {
    hydratedItems,
    sellerBreakdownEntries,
    aggregateBreakdown,
    sellerCount: sellerBreakdownEntries.length,
    itemCount: hydratedItems.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    // Audit Phase 5 (C-2 + H-6): `null` when the flag is off OR no
    // coupon was supplied. When present, callers persist this on every
    // Order document so per-user usage counts and audits replay
    // deterministically against the rule that was in effect.
    couponSnapshot: resolvedCouponSnapshot,
    coupon: resolvedCoupon,
    freeDeliveryApplied: applyFreeDelivery,
  };
}

export default {
  buildCheckoutPricingSnapshot,
  groupHydratedItemsBySeller,
};
