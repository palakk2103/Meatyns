import { sortByDisplayOrder } from "../utils/productDisplayOrder.js";
import mongoose from "mongoose";
import Product from "../models/product.js";
import Category from "../models/category.js";
import Seller from "../models/seller.js";
import {
  getSellerCurrentOpenStatus,
  getSellerStoreStatus,
  STORE_STATUS_FIELDS,
} from "../services/storeStatusService.js";
import { handleResponse } from "../utils/helper.js";
import { estimateBrowseDeliveryEta } from "../services/deliverySlotService.js";
import { getDeliveryDistanceKm } from "../services/mapsRouteService.js";
import { resolveDeliveryModeForSeller } from "../services/thirdPartyDelivery/cityDeliveryConfigService.js";
import { getOrCreateFinanceSettings } from "../services/finance/financeSettingsService.js";
import { slugify } from "../utils/slugify.js";
import getPagination from "../utils/pagination.js";
import {
  parseCustomerCoordinates,
  getNearbySellerIdsForCustomer,
  resolveSelectedSellerForCustomer,
} from "../services/customerVisibilityService.js";
import Customer from "../models/customer.js";
import {
  isCityLive,
  isCustomerPilotModeOn,
  isPilotAllowedPhone,
  pilotAccessResponseData,
} from "../utils/customerPilotAccess.js";

/* ===============================
   LOCATION SERVICEABILITY (public)
   Does any outlet's service radius cover (lat, lng)? The customer app shows
   "we don't deliver here" instead of the catalogue when it does not.
================================ */
export const getLocationServiceability = async (req, res) => {
  try {
    const coords = parseCustomerCoordinates(req.query || {});
    if (!coords.valid) {
      return handleResponse(res, 400, "Valid lat and lng are required");
    }
    const selected = await resolveSelectedSellerForCustomer(coords.lat, coords.lng);
    let distanceKm = selected ? Number(selected.distanceKm.toFixed(2)) : null;

    // Tell the customer WHICH outlet their products come from, how far it is
    // and roughly how long delivery takes. Best-effort: never fail the
    // serviceability answer because of this extra info.
    let outlet = null;
    if (selected) {
      try {
        const [sellerDoc, financeSettings] = await Promise.all([
          Seller.findById(selected.sellerId).select(`_id shopName locality city location ${STORE_STATUS_FIELDS}`).lean(),
          getOrCreateFinanceSettings().catch(() => null),
        ]);
        const sellerCoords = sellerDoc?.location?.coordinates;
        if (Array.isArray(sellerCoords) && sellerCoords.length >= 2) {
          const [sellerLng, sellerLat] = sellerCoords;
          const roadKm = await getDeliveryDistanceKm(
            { lat: Number(sellerLat), lng: Number(sellerLng) },
            { lat: coords.lat, lng: coords.lng },
          ).catch(() => null);
          if (Number.isFinite(roadKm) && roadKm > 0) {
            distanceKm = Number(roadKm.toFixed(2));
          }
        }
        const deliveryMode = await resolveDeliveryModeForSeller(selected.sellerId).catch(() => null);
        const eta = estimateBrowseDeliveryEta({
          thirdParty: deliveryMode?.mode === "THIRD_PARTY",
          distanceKm: distanceKm ?? selected.distanceKm,
          sellerCity: sellerDoc?.city || null,
          deliveryConfig: financeSettings?.deliveryConfig || {},
        });
        outlet = {
          id: String(selected.sellerId),
          name: sellerDoc?.shopName || "Meatyns outlet",
          locality: sellerDoc?.locality || "",
          city: sellerDoc?.city || "",
          distanceKm,
          etaLabel: eta.label,
          etaMinMinutes: eta.minMinutes,
          etaMaxMinutes: eta.maxMinutes,
          deliveryMethod: eta.method,
          // Open/closed now, today's hours, holiday and next opening time, so
          // the app can show "Closed today - opens tomorrow 9:00 AM".
          storeStatus: getSellerStoreStatus(sellerDoc),
        };
      } catch (infoError) {
        logger.warn?.("[serviceability] outlet info failed", { error: infoError.message });
      }
    }

    // Check city-based pilot launch lock (e.g. Pune live, Kolhapur "launching soon").
    // Test numbers (PILOT_PHONES) and non-customer roles bypass this lock and
    // can also enter the app even if their current test GPS is outside radius.
    let pilotBlocked = false;
    let pilotNotice = null;
    let isTestCustomer = false;
    if (isCustomerPilotModeOn()) {
      if (req.user?.id && req.user?.role === "customer") {
        const customer = await Customer.findById(req.user.id).select("phone").lean().catch(() => null);
        isTestCustomer = Boolean(customer && isPilotAllowedPhone(customer.phone));
      } else if (req.user?.role && req.user.role !== "customer") {
        isTestCustomer = true;
      }

      const detectedCity = outlet?.city || req.query?.city || "";
      if (!isTestCustomer && detectedCity && !isCityLive(detectedCity)) {
        pilotBlocked = true;
        pilotNotice = pilotAccessResponseData();
      }
    }

    return handleResponse(res, 200, "Location serviceability evaluated", {
      serviceable: isTestCustomer ? true : Boolean(selected) && !pilotBlocked,
      pilotBlocked,
      pilotNotice,
      sellerId: selected?.sellerId || null,
      distanceKm,
      outlet,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
import {
  enqueueProductIndex,
  enqueueProductRemoval,
} from "../services/searchSyncService.js";
import { syncProductToAllSellers } from "../services/catalogSyncService.js";
import { buildCityCategoryFilter, isProductHiddenForItsStore } from "../services/categoryCityService.js";
import { buildKey, getOrSet, getTTL, invalidate } from "../services/cacheService.js";
import { uploadToCloudinary } from "../services/mediaService.js";
import logger from "../services/logger.js";
import { resolveCategoryName, resolveSellerName } from "../services/entityNameCache.js";
import {
  PRODUCT_APPROVAL_STATUS,
  getProductApprovalConfig,
  getApprovedOrLegacyFilter,
  buildApprovalStatusFilter,
  normalizeProductModerationFields,
  sanitizeApprovalNote,
  resolveProductApprovalStatus,
} from "../services/productModerationService.js";
import { buildSearchRegex } from "../utils/regex.js";

// Phase 3 P3-5: when search term is reasonably specific and the env flag
// is enabled, prefer Mongo's `name + tags` text index over case-insensitive
// regex. Default OFF — keeps existing substring-search semantics so the
// behavior of the customer-facing search bar is unchanged unless explicitly
// opted in by ops.
function isProductTextSearchEnabled() {
  return (
    String(process.env.PRODUCT_SEARCH_USE_TEXT || "false").toLowerCase() === "true"
  );
}

function buildProductListKey(queryParams) {
  const sorted = Object.keys(queryParams)
    .sort()
    .reduce((acc, k) => {
      acc[k] = String(queryParams[k] ?? "").trim().toLowerCase();
      return acc;
    }, {});
  return buildKey("catalog", "productList", JSON.stringify(sorted));
}

function isCustomerVisibilityRequest(req) {
  const role = String(req.user?.role || "").toLowerCase();
  // Admin and seller should not be subject to location filtering
  return !role || (role !== "admin" && role !== "seller" && role !== "delivery");
}

function parseSellerIdFilters({ sellerId, sellerIds }) {
  if (typeof sellerIds === "string" && sellerIds.trim()) {
    return sellerIds
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean)
      .map(String);
  }

  if (sellerId) {
    return [String(sellerId)];
  }

  return [];
}

function makeProductSku(name, index = 1) {
  const prefix = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 5) || "item";
  return `${prefix}-${String(index).padStart(3, "0")}`;
}

function parseJsonIfString(value) {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  try {
    return JSON.parse(trimmed);
  } catch {
    return value;
  }
}

function normalizeUrl(value) {
  const normalized = String(value || "").trim();
  if (/^https?:\/\//i.test(normalized) || /^data:image\//i.test(normalized)) {
    return normalized;
  }
  return "";
}

function parseImageList(input) {
  const candidate = parseJsonIfString(input);
  if (Array.isArray(candidate)) {
    return candidate.map((item) => normalizeUrl(item)).filter(Boolean);
  }
  if (typeof candidate === "string" && candidate.includes(",")) {
    return candidate
      .split(",")
      .map((item) => normalizeUrl(item))
      .filter(Boolean);
  }
  const single = normalizeUrl(candidate);
  return single ? [single] : [];
}

function applyMediaFields(productData, existingProduct = null) {
  const explicitMainImage = normalizeUrl(productData.mainImage || productData.mainImageUrl);
  const galleryImages = parseImageList(productData.galleryImages);
  const genericImages = parseImageList(productData.images);

  const mergedGallery = [...galleryImages, ...genericImages].filter(Boolean);
  if (explicitMainImage) {
    productData.mainImage = explicitMainImage;
  } else if (mergedGallery.length > 0) {
    productData.mainImage = mergedGallery[0];
    mergedGallery.shift();
  } else if (existingProduct && existingProduct.mainImage) {
    productData.mainImage = existingProduct.mainImage;
  }

  if (mergedGallery.length > 0) {
    productData.galleryImages = mergedGallery;
  } else if (existingProduct && existingProduct.galleryImages && existingProduct.galleryImages.length > 0) {
    productData.galleryImages = existingProduct.galleryImages;
  }
}

function normalizeMeatAttributes(productData) {
  if (productData.cutType !== undefined) {
    productData.cutType = String(productData.cutType || "").trim() || null;
  }
  if (productData.boneType !== undefined) {
    const val = String(productData.boneType || "").trim();
    productData.boneType = ["bone_in", "boneless", "not_applicable"].includes(val) ? val : null;
  }
  if (productData.skinType !== undefined) {
    const val = String(productData.skinType || "").trim();
    productData.skinType = ["skin_on", "skinless", "not_applicable"].includes(val) ? val : null;
  }
  if (productData.freshness !== undefined) {
    const val = String(productData.freshness || "").trim();
    productData.freshness = ["fresh", "chilled", "frozen", "not_applicable"].includes(val) ? val : null;
  }
}

function normalizeProductUnitsAndScheduling(productData) {
  if (productData.unit !== undefined) {
    const rawUnit = String(productData.unit || "").trim().toLowerCase();
    const unitMap = { packet: "pack", unit: "pc", pcs: "pc", pieces: "pc", packs: "pack", boxes: "box", grams: "g", kilograms: "kg" };
    const mapped = unitMap[rawUnit] || rawUnit;
    productData.unit = ["g", "kg", "pc", "pack", "box"].includes(mapped) ? mapped : "pack";
  }
  if (productData.unitValue !== undefined) {
    const val = Number(productData.unitValue);
    productData.unitValue = Number.isFinite(val) && val > 0 ? val : 1;
  }
  if (productData.orderIncrement !== undefined) {
    const inc = Number(productData.orderIncrement);
    productData.orderIncrement = Number.isFinite(inc) && inc > 0 ? inc : 1;
  }
  if (productData.minOrderQty !== undefined) {
    const minQ = Number(productData.minOrderQty);
    productData.minOrderQty = Number.isFinite(minQ) && minQ > 0 ? minQ : 1;
  }
  if (productData.maxOrderQty !== undefined) {
    const maxQ = Number(productData.maxOrderQty);
    productData.maxOrderQty = Number.isFinite(maxQ) && maxQ > 0 ? maxQ : null;
  }
  if (productData.isScheduled !== undefined) {
    productData.isScheduled = Boolean(productData.isScheduled === true || productData.isScheduled === "true");
  }
  if (productData.scheduleDays !== undefined) {
    let days = productData.scheduleDays;
    if (typeof days === "string") {
      try { days = JSON.parse(days); } catch { days = days.split(",").map(d => d.trim()); }
    }
    const validDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    productData.scheduleDays = Array.isArray(days) ? days.filter(d => validDays.includes(d)) : [];
  }
  if (productData.availableFromTime !== undefined) {
    productData.availableFromTime = String(productData.availableFromTime || "").trim() || null;
  }
  if (productData.availableToTime !== undefined) {
    productData.availableToTime = String(productData.availableToTime || "").trim() || null;
  }
  if (productData.scheduleStartDate !== undefined) {
    productData.scheduleStartDate = productData.scheduleStartDate ? new Date(productData.scheduleStartDate) : null;
  }
  if (productData.scheduleEndDate !== undefined) {
    productData.scheduleEndDate = productData.scheduleEndDate ? new Date(productData.scheduleEndDate) : null;
  }
}

async function validateCategoryHierarchy({ headerId, categoryId, subcategoryId }) {
  if (categoryId && mongoose.Types.ObjectId.isValid(categoryId)) {
    const cat = await Category.findById(categoryId).select("_id parentId status type").lean();
    if (!cat) return { valid: false, message: "Category not found" };
    if (headerId && cat.parentId && mongoose.Types.ObjectId.isValid(headerId) && String(cat.parentId) !== String(headerId)) {
      return { valid: false, message: "Selected category does not belong to the selected header" };
    }
  }
  if (subcategoryId && mongoose.Types.ObjectId.isValid(subcategoryId)) {
    const sub = await Category.findById(subcategoryId).select("_id parentId status type").lean();
    if (!sub) return { valid: false, message: "Subcategory not found" };
    if (categoryId && sub.parentId && mongoose.Types.ObjectId.isValid(categoryId) && String(sub.parentId) !== String(categoryId)) {
      return { valid: false, message: "Selected subcategory does not belong to the selected category" };
    }
  }
  return { valid: true };
}




async function handleBase64Images(productData) {
  if (productData.mainImage && String(productData.mainImage).startsWith("data:image/")) {
    try {
      const parts = productData.mainImage.split(",");
      if (parts.length > 1) {
        const mimeMatch = parts[0].match(/data:(image\/[a-zA-Z0-9.+]+);base64/);
        const mimeType = mimeMatch ? mimeMatch[1] : "image/jpeg";
        const buffer = Buffer.from(parts[1], "base64");
        const uploadedUrl = await uploadToCloudinary(buffer, "products", { mimeType, resourceType: "image" });
        if (uploadedUrl) {
          productData.mainImage = uploadedUrl;
        }
      }
    } catch (err) {
      logger.error("Failed to upload base64 mainImage to Cloudinary", { error: err });
    }
  }
}

const RESTRICTED_MODERATION_FIELDS = [
  "approvalStatus",
  "approvalRequestedAt",
  "approvalReviewedAt",
  "approvalReviewedBy",
  "approvalNote",
  "lastSubmittedByRole",
];

function stripRestrictedModerationFields(payload = {}) {
  for (const field of RESTRICTED_MODERATION_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(payload, field)) {
      delete payload[field];
    }
  }
}

function normalizeProductDocumentModeration(product) {
  if (!product) return product;
  return normalizeProductModerationFields(product);
}

function normalizeProductListModeration(items = []) {
  if (!Array.isArray(items)) return [];
  return items.map((item) => normalizeProductDocumentModeration(item));
}

function buildSellerPendingModerationUpdate() {
  return {
    approvalStatus: PRODUCT_APPROVAL_STATUS.PENDING,
    approvalRequestedAt: new Date(),
    approvalReviewedAt: null,
    approvalReviewedBy: null,
    approvalNote: "",
    lastSubmittedByRole: "seller",
  };
}

function buildSellerApprovedModerationUpdate() {
  return {
    approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED,
    approvalRequestedAt: null,
    approvalReviewedAt: null,
    approvalReviewedBy: null,
    approvalNote: "",
    lastSubmittedByRole: "seller",
  };
}

function buildAdminApprovedModerationUpdate(adminId, note = "") {
  return {
    approvalStatus: PRODUCT_APPROVAL_STATUS.APPROVED,
    approvalRequestedAt: null,
    approvalReviewedAt: new Date(),
    approvalReviewedBy: adminId || null,
    approvalNote: sanitizeApprovalNote(note),
    lastSubmittedByRole: "admin",
  };
}

function buildAdminRejectedModerationUpdate(adminId, note = "") {
  return {
    approvalStatus: PRODUCT_APPROVAL_STATUS.REJECTED,
    approvalRequestedAt: null,
    approvalReviewedAt: new Date(),
    approvalReviewedBy: adminId || null,
    approvalNote: sanitizeApprovalNote(note),
    lastSubmittedByRole: "admin",
  };
}

/* ===============================
   GET ALL PRODUCTS (Public/Admin)
================================ */
export const getProducts = async (req, res) => {
  try {
    const {
      search,
      category,
      subcategory,
      header,
      status,
      approvalStatus,
      sellerId,
      featured,
      categoryId,
      subcategoryId,
      headerId,
      categoryIds,
      sellerIds,
      sort,
      lat,
      lng,
      cutType,
      boneType,
      skinType,
      freshness,
    } = req.query;
    const enforceRadius = isCustomerVisibilityRequest(req);

    const query = {};
    if (search) {
      const term = String(search).trim();
      if (term) {
        if (isProductTextSearchEnabled() && term.length >= 3) {
          query.$text = { $search: term };
        } else {
          const searchRegex = buildSearchRegex(term, { anchored: false });
          query.$or = [
            { name: searchRegex },
            { tags: searchRegex },
            { brand: searchRegex },
            { description: searchRegex },
          ];
        }
      }
    }

    // Support both field names for flexibility (backward compatibility)
    const finalHeaderId = header || headerId;
    const finalCategoryId = category || categoryId;
    const finalSubcategoryId = subcategory || subcategoryId;

    if (finalHeaderId && finalHeaderId !== "all") query.headerId = finalHeaderId;
    if (finalCategoryId && finalCategoryId !== "all") query.categoryId = finalCategoryId;
    if (finalSubcategoryId && finalSubcategoryId !== "all") query.subcategoryId = finalSubcategoryId;

    const requestedSellerIds = parseSellerIdFilters({ sellerId, sellerIds });
    const coords = parseCustomerCoordinates({ lat, lng });
    let customerSellerIds = [];
    if (coords.valid) {
      const nearbySellerIds = await getNearbySellerIdsForCustomer(
        coords.lat,
        coords.lng,
      );

      if (nearbySellerIds.length > 0) {
        const nearbySet = new Set(nearbySellerIds.map(String));
        const finalSellerIds = requestedSellerIds.length
          ? requestedSellerIds.filter((id) => nearbySet.has(String(id)))
          : nearbySellerIds;

        if (finalSellerIds.length > 0) {
          customerSellerIds = finalSellerIds;
          query.sellerId =
            finalSellerIds.length === 1
              ? finalSellerIds[0]
              : { $in: finalSellerIds };
        } else {
          // Requested seller is outside service radius
          query.sellerId = { $in: [] };
        }
      } else {
        // Customer location has no active serving outlet within service radius
        query.sellerId = { $in: [] };
      }
    }

    if (categoryIds && typeof categoryIds === "string") {
      const ids = categoryIds
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id && id !== "all");
      if (ids.length) query.categoryId = { $in: ids };
    }
    // Multiple sellers: sellerIds=id1,id2 (or single sellerId)
    if (!query.sellerId) {
      if (sellerIds && typeof sellerIds === "string") {
        const ids = sellerIds
          .split(",")
          .map((id) => id.trim())
          .filter((id) => id && id !== "all");
        if (ids.length) query.sellerId = { $in: ids };
      } else if (sellerId) {
        query.sellerId = sellerId;
      }
    }

    if (featured !== undefined) query.isFeatured = featured === "true";

    if (cutType && typeof cutType === "string" && cutType !== "all") {
      const cuts = cutType
        .split(",")
        .map((c) => c.trim().toLowerCase())
        .filter(Boolean);
      if (cuts.length === 1) {
        query.cutType = cuts[0];
      } else if (cuts.length > 1) {
        query.cutType = { $in: cuts };
      }
    }

    if (boneType && typeof boneType === "string" && boneType !== "all") {
      const bones = boneType
        .split(",")
        .map((b) => b.trim().toLowerCase())
        .filter(Boolean);
      if (bones.length === 1) {
        query.boneType = bones[0];
      } else if (bones.length > 1) {
        query.boneType = { $in: bones };
      }
    }

    if (skinType && typeof skinType === "string" && skinType !== "all") {
      const skins = skinType
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (skins.length === 1) {
        query.skinType = skins[0];
      } else if (skins.length > 1) {
        query.skinType = { $in: skins };
      }
    }

    if (freshness && typeof freshness === "string" && freshness !== "all") {
      const f = freshness
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      if (f.length === 1) {
        query.freshness = f[0];
      } else if (f.length > 1) {
        query.freshness = { $in: f };
      }
    }

    let finalQuery = { ...query };
    if (enforceRadius) {
      finalQuery.status = "active";
      finalQuery = { $and: [finalQuery, getApprovedOrLegacyFilter()] };
      // Categories limited to other cities (e.g. Grocery only in Kolhapur).
      const cityFilter = await buildCityCategoryFilter(customerSellerIds);
      if (cityFilter) finalQuery.$and.push(cityFilter);
    } else {
      if (status && status !== "all") {
        finalQuery.status = status;
      }
      if (approvalStatus && String(approvalStatus).trim().toLowerCase() !== "all") {
        const moderationFilter = buildApprovalStatusFilter(approvalStatus);
        if (Object.keys(moderationFilter).length > 0) {
          finalQuery = { $and: [finalQuery, moderationFilter] };
        }
      }
    }

    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 24,
      maxLimit: 1000,
    });

    const sortMap = {
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      "name-asc": { name: 1, createdAt: -1 },
      "name-desc": { name: -1, createdAt: -1 },
      "price-asc": { price: 1, createdAt: -1 },
      "price-desc": { price: -1, createdAt: -1 },
      "stock-asc": { stock: 1, createdAt: -1 },
      "stock-desc": { stock: -1, createdAt: -1 },
    };
    const sortQuery = sortMap[String(sort || "newest").toLowerCase()] || sortMap.newest;

    const fetchFn = async () => {
      // "catalog" = the client's product sequence (ranked before paginating).
      const catalogPage = String(sort || "").toLowerCase() === "catalog"
        ? await getCatalogOrderPage(finalQuery, skip, limit)
        : null;

      const [foundProducts, total] = await Promise.all([
        Product.find(catalogPage ? catalogPage.filter : finalQuery)
          .select(
            "name slug metaTitle metaDescription seoKeywords description sku price salePrice stock brand weight mainImage galleryImages headerId categoryId subcategoryId sellerId status approvalStatus approvalRequestedAt approvalReviewedAt approvalReviewedBy approvalNote lastSubmittedByRole isFeatured variants isAvailable stockMode createdAt cutType boneType skinType freshness unit unitValue orderIncrement minOrderQty maxOrderQty isScheduled scheduleDays availableFromTime availableToTime tieredPricing",
          )
          // No .populate() — names resolved via cache-backed entityNameCache
          .sort(sortQuery)
          .skip(catalogPage ? 0 : skip)
          .limit(limit)
          .lean(),
        Product.countDocuments(finalQuery),
      ]);
      const rawProducts = catalogPage
        ? catalogPage.reorder(foundProducts)
        : foundProducts;

      // Collect unique category IDs (headerId, categoryId, subcategoryId) and seller IDs
      const categoryIdSet = new Set();
      const sellerIdSet = new Set();
      for (const p of rawProducts) {
        if (p.headerId) categoryIdSet.add(String(p.headerId));
        if (p.categoryId) categoryIdSet.add(String(p.categoryId));
        if (p.subcategoryId) categoryIdSet.add(String(p.subcategoryId));
        if (p.sellerId) sellerIdSet.add(String(p.sellerId));
      }

      // Resolve names in parallel via cache-backed service
      const [categoryEntries, sellerEntries] = await Promise.all([
        Promise.all(
          [...categoryIdSet].map(async (id) => [id, await resolveCategoryName(id)]),
        ),
        Promise.all(
          [...sellerIdSet].map(async (id) => [id, await resolveSellerName(id)]),
        ),
      ]);

      const nameMap = Object.fromEntries([...categoryEntries, ...sellerEntries]);

      // Fetch full seller docs for open status check
      const sellerDocs = sellerIdSet.size > 0
        ? await Seller.find({ _id: { $in: [...sellerIdSet] } })
            .select("_id shopName isOnline isManualOverride adminClosed storeHours holidays isActive applicationStatus")
            .lean()
        : [];
      
      const sellerMap = {};
      for (const s of sellerDocs) {
        sellerMap[String(s._id)] = {
          _id: s._id,
          shopName: s.shopName,
          isStoreOpen: getSellerCurrentOpenStatus(s),
        };
      }

      // Enrich products to match the shape previously returned by .populate()
      const products = rawProducts.map((p) => {
        const sInfo = p.sellerId ? sellerMap[String(p.sellerId)] : null;
        const isStoreOpen = sInfo ? sInfo.isStoreOpen : true;
        return {
          ...p,
          headerId: p.headerId
            ? { _id: p.headerId, name: nameMap[String(p.headerId)] ?? null }
            : null,
          categoryId: p.categoryId
            ? { _id: p.categoryId, name: nameMap[String(p.categoryId)] ?? null }
            : null,
          subcategoryId: p.subcategoryId
            ? { _id: p.subcategoryId, name: nameMap[String(p.subcategoryId)] ?? null }
            : null,
          sellerId: p.sellerId
            ? {
                _id: p.sellerId,
                shopName: sInfo?.shopName || (nameMap[String(p.sellerId)] ?? null),
                isStoreOpen,
              }
            : null,
          isStoreOpen,
        };
      });

      return {
        items: normalizeProductListModeration(products),
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      };
    };

    const role = String(req.user?.role || "").toLowerCase();
    const shouldCache = !role || (role !== "admin" && role !== "seller");

    const result = shouldCache
      ? await getOrSet(buildProductListKey(req.query), fetchFn, getTTL("productList"))
      : await fetchFn();

    return handleResponse(res, 200, "Products fetched successfully", result);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

// Filter for one page of the client's catalog sequence. The sequence is by product
// name, so it is ranked here (before paginating) rather than by a Mongo sort.
const getCatalogOrderPage = async (query, skip, limit) => {
  const rows = await Product.find(query)
    .select("name sellerId")
    .sort({ createdAt: -1, _id: -1 })
    .lean();
  const ids = sortByDisplayOrder(rows)
    .slice(skip, skip + limit)
    .map((row) => row._id);
  const position = new Map(ids.map((id, index) => [String(id), index]));
  return {
    filter: { _id: { $in: ids } },
    reorder: (docs) =>
      [...docs].sort((a, b) => position.get(String(a._id)) - position.get(String(b._id))),
  };
};

/* ===============================
   GET SELLER PRODUCTS
================================ */
export const getSellerProducts = async (req, res) => {
  try {
    const sellerId = req.user.id;
    const { stockStatus, sort, approvalStatus } = req.query;
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 20,
      maxLimit: 100,
    });

    const baseSellerQuery = { sellerId };
    const query = { ...baseSellerQuery };
    if (stockStatus === "in") {
      query.stock = { $gt: 0 };
    } else if (stockStatus === "out") {
      query.stock = 0;
    } else if (stockStatus === "low") {
      query.stock = { $gt: 0 };
      query.$expr = { $lte: ["$stock", { $ifNull: ["$lowStockAlert", 5] }] };
    }

    if (approvalStatus && String(approvalStatus).trim().toLowerCase() !== "all") {
      const approvalFilter = buildApprovalStatusFilter(approvalStatus);
      if (Object.keys(approvalFilter).length > 0) {
        Object.assign(query, approvalFilter);
      }
    }

    const sortMap = {
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      "name-asc": { name: 1, createdAt: -1 },
      "name-desc": { name: -1, createdAt: -1 },
      "price-asc": { price: 1, createdAt: -1 },
      "price-desc": { price: -1, createdAt: -1 },
      "stock-asc": { stock: 1, createdAt: -1 },
      "stock-desc": { stock: -1, createdAt: -1 },
    };
    const sortQuery = sortMap[String(sort || "newest").toLowerCase()] || sortMap.newest;

    const catalogPage = String(sort || "").toLowerCase() === "catalog"
      ? await getCatalogOrderPage(query, skip, limit)
      : null;

    const [
      products,
      total,
      totalAll,
      activeCount,
      lowStockCount,
      outOfStockCount,
      pendingCount,
      approvedCount,
      rejectedCount,
    ] = await Promise.all([
      Product.find(catalogPage ? catalogPage.filter : query)
        .select(
          "name slug metaTitle metaDescription seoKeywords description sku price salePrice stock lowStockAlert brand weight mainImage galleryImages headerId categoryId subcategoryId sellerId status approvalStatus approvalRequestedAt approvalReviewedAt approvalReviewedBy approvalNote lastSubmittedByRole isFeatured variants isAvailable stockMode priceOverride createdAt",
        )
        .populate("headerId", "name")
        .populate("categoryId", "name")
        .populate("subcategoryId", "name")
        .populate("sellerId", "shopName")
        .sort(sortQuery)
        .skip(catalogPage ? 0 : skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(query),
      Product.countDocuments(baseSellerQuery),
      Product.countDocuments({ ...baseSellerQuery, status: "active" }),
      Product.countDocuments({
        ...baseSellerQuery,
        $expr: {
          $and: [
            {
              $gt: [
                {
                  $convert: {
                    input: "$stock",
                    to: "double",
                    onError: 0,
                    onNull: 0,
                  },
                },
                0,
              ],
            },
            {
              $lte: [
                {
                  $convert: {
                    input: "$stock",
                    to: "double",
                    onError: 0,
                    onNull: 0,
                  },
                },
                {
                  $let: {
                    vars: {
                      rawThreshold: {
                        $convert: {
                          input: "$lowStockAlert",
                          to: "double",
                          onError: 0,
                          onNull: 0,
                        },
                      },
                    },
                    in: {
                      $cond: [{ $gt: ["$$rawThreshold", 0] }, "$$rawThreshold", 5],
                    },
                  },
                },
              ],
            },
          ],
        },
      }),
      Product.countDocuments({ ...baseSellerQuery, stock: 0 }),
      Product.countDocuments({
        ...baseSellerQuery,
        approvalStatus: PRODUCT_APPROVAL_STATUS.PENDING,
      }),
      Product.countDocuments({
        ...baseSellerQuery,
        $and: [
          { ...baseSellerQuery },
          buildApprovalStatusFilter(PRODUCT_APPROVAL_STATUS.APPROVED),
        ],
      }),
      Product.countDocuments({
        ...baseSellerQuery,
        approvalStatus: PRODUCT_APPROVAL_STATUS.REJECTED,
      }),
    ]);

    // Stock is admin-only: sellers never receive quantities.
    // [DISABLED - seller stock] To show sellers stock again, return
    // `catalogPage ? catalogPage.reorder(products) : products` without .map(withoutStock).
    const withoutStock = (p) => {
      const { stock, lowStockAlert, ...rest } = p;
      return {
        ...rest,
        variants: (p.variants || []).map(({ stock: _vStock, ...v }) => v),
      };
    };

    return handleResponse(res, 200, "Seller products fetched", {
      items: normalizeProductListModeration(
        (catalogPage ? catalogPage.reorder(products) : products).map(withoutStock),
      ),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      summary: {
        total: totalAll,
        active: activeCount,
        // [DISABLED - seller stock] was: lowStock: lowStockCount, outOfStock: outOfStockCount,
        lowStock: null,
        outOfStock: null,
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
      },
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

async function generateUniqueSlug(text, excludeProductId = null) {
  const baseSlug = slugify(text);
  let slug = baseSlug;
  let count = 0;
  while (true) {
    const query = { slug };
    if (excludeProductId) {
      query._id = { $ne: excludeProductId };
    }
    const exists = await Product.findOne(query);
    if (!exists) {
      break;
    }
    count++;
    slug = `${baseSlug}-${count}`;
  }
  return slug;
}

async function generateUniqueSku(text, index = 1, excludeProductId = null) {
  let baseSku = String(text || "").includes("-") ? text : makeProductSku(text, index);
  baseSku = String(baseSku).trim();
  let sku = baseSku;
  let count = 0;
  while (true) {
    const query = { sku };
    if (excludeProductId) {
      query._id = { $ne: excludeProductId };
    }
    const exists = await Product.findOne(query);
    if (!exists) {
      break;
    }
    count++;
    sku = `${baseSku}-${count}`;
  }
  return sku;
}

/* ===============================
   CREATE PRODUCT
================================ */
export const createProduct = async (req, res) => {
  try {
    console.log("=== CREATE PRODUCT DEBUG ===");
    console.log("req.body:", req.body);
    console.log("req.files:", req.files?.map(f => ({ fieldname: f.fieldname, size: f.size, mimetype: f.mimetype })));
    const role = String(req.user?.role || "").toLowerCase();
    const productData = { ...req.body };
    stripRestrictedModerationFields(productData);

    if (role === "admin") {
      if (!productData.sellerId) {
        return handleResponse(res, 400, "sellerId is required for admin-created products");
      }
    } else {
      productData.sellerId = req.user.id;
    }

    // Handle multipart files (mainImage and galleryImages) in parallel
    const files = req.files || [];
    if (files.length > 0) {
      const uploadPromises = files.map(async (file) => {
        try {
          console.log(`Uploading file ${file.fieldname} to Cloudinary...`);
          const url = await uploadToCloudinary(file.buffer, "products", {
            mimeType: file.mimetype,
            resourceType: "image",
          });
          return { fieldname: file.fieldname, url };
        } catch (err) {
          logger.error("Cloudinary upload failed", {
            scope: "createProduct",
            error: err,
          });
          return null;
        }
      });

      const uploadResults = await Promise.all(uploadPromises);
      const galleryUrls = [];
      for (const result of uploadResults) {
        if (!result) continue;
        if (result.fieldname === "mainImage") {
          productData.mainImage = result.url;
        } else if (result.fieldname === "galleryImages") {
          galleryUrls.push(result.url);
        }
      }
      if (galleryUrls.length > 0) {
        productData.galleryImages = galleryUrls;
      }
    }

    // Parse JSON fields if they come as strings from FormData
    if (typeof productData.variants === "string") {
      try {
        productData.variants = JSON.parse(productData.variants);
      } catch (e) {
        logger.error("Failed to parse variants JSON", {
          scope: "createProduct",
          error: e,
        });
      }
    }
    if (typeof productData.tags === "string" && productData.tags.startsWith("[")) {
      try {
        productData.tags = JSON.parse(productData.tags);
      } catch (e) {
        // Not JSON, keep as is
      }
    }

    if (!productData.name) {
      return handleResponse(res, 400, "Product name is required");
    }
    
    // Auto-generate or sanitize slug
    if (!productData.slug || String(productData.slug).trim() === "") {
      productData.slug = await generateUniqueSlug(productData.name);
    } else {
      productData.slug = await generateUniqueSlug(productData.slug);
    }

    productData.metaTitle =
      typeof productData.metaTitle === "string"
        ? productData.metaTitle.trim()
        : "";

    productData.metaDescription =
      typeof productData.metaDescription === "string"
        ? productData.metaDescription.trim()
        : "";

    // Parse and sanitize seoKeywords
    if (typeof productData.seoKeywords === "string") {
      try {
        const parsed = JSON.parse(productData.seoKeywords);
        productData.seoKeywords = Array.isArray(parsed)
          ? parsed
          : productData.seoKeywords.split(",");
      } catch (e) {
        productData.seoKeywords = productData.seoKeywords.split(",");
      }
    }
    if (Array.isArray(productData.seoKeywords)) {
      productData.seoKeywords = Array.from(
        new Set(
          productData.seoKeywords
            .map((k) => (typeof k === "string" ? k.trim() : ""))
            .filter((k) => k.length > 0)
        )
      );
    } else {
      productData.seoKeywords = [];
    }

    productData.description =
      typeof productData.description === "string"
        ? productData.description.trim()
        : productData.description || "";

    // Auto-generate product SKU if missing
    if (!productData.sku || String(productData.sku).trim() === "") {
      productData.sku = await generateUniqueSku(productData.name, 1);
    } else {
      productData.sku = await generateUniqueSku(productData.sku, 1);
    }

    applyMediaFields(productData);
    await handleBase64Images(productData);
    normalizeMeatAttributes(productData);
    normalizeProductUnitsAndScheduling(productData);

    if (productData.categoryId || productData.subcategoryId) {
      const hierarchyCheck = await validateCategoryHierarchy({
        headerId: productData.headerId,
        categoryId: productData.categoryId,
        subcategoryId: productData.subcategoryId,
      });
      if (!hierarchyCheck.valid) {
        return handleResponse(res, 400, hierarchyCheck.message);
      }
    }

    // Handle tags if string
    if (typeof productData.tags === "string") {
      productData.tags = productData.tags.split(",").map((tag) => tag.trim());
    }

    // Handle variants if string (multipart/form-data sends as string)
    if (typeof productData.variants === "string") {
      try {
        productData.variants = JSON.parse(productData.variants);
      } catch (e) {
        productData.variants = [];
      }
    }

    if (Array.isArray(productData.variants)) {
      productData.variants = await Promise.all(
        productData.variants.map(async (variant, idx) => {
          const variantSku = variant?.sku && String(variant.sku).trim()
            ? variant.sku
            : makeProductSku(productData.name, idx + 1);
          return {
            ...variant,
            sku: await generateUniqueSku(variantSku, 1),
          };
        })
      );
    }

    let moderationUpdate = {};
    let successMessage = "Product created successfully";

    if (role === "admin") {
      moderationUpdate = buildAdminApprovedModerationUpdate(req.user?.id || null);
    } else {
      const approvalConfig = await getProductApprovalConfig();
      if (approvalConfig.sellerCreateRequiresApproval) {
        moderationUpdate = buildSellerPendingModerationUpdate();
        successMessage = "Product submitted for admin approval";
      } else {
        moderationUpdate = buildSellerApprovedModerationUpdate();
      }
    }
    Object.assign(productData, moderationUpdate);

    const product = await Product.create(productData);
    
    if (product && product._id) {
      // Enqueue search indexing asynchronously
      await enqueueProductIndex(product._id.toString());
      await invalidate(`cache:catalog:product:${product._id.toString()}`);

      // Admin catalogue products are sold by every store: copy to all sellers.
      if (role === "admin") {
        try {
          await syncProductToAllSellers(product._id);
        } catch (syncErr) {
          logger.error("Catalogue sync error", { scope: "createProduct", error: syncErr });
        }
      }
    }

    try {
      await invalidate(buildKey("catalog", "productList", "*"));
      await invalidate("cache:offersections:public:*");
      await invalidate("cache:search:*");
      await invalidate("cache:sellers:nearby:*");
    } catch (cacheErr) {
      logger.error("Cache invalidation error", {
        scope: "createProduct",
        error: cacheErr,
      });
    }

    return handleResponse(
      res,
      201,
      successMessage,
      normalizeProductDocumentModeration(product?.toObject?.() || product),
    );
  } catch (error) {
    logger.error("Create Product Error", { scope: "createProduct", error });
    if (error.code === 11000) {
      return handleResponse(res, 400, "Slug or SKU already exists");
    }
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   UPDATE PRODUCT
================================ */
export const updateProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const sellerId = req.user.id;
    const role = String(req.user.role || "").toLowerCase();
    const productData = { ...req.body };
    stripRestrictedModerationFields(productData);
    if (Object.prototype.hasOwnProperty.call(productData, "sellerId")) {
      delete productData.sellerId;
    }

    // Handle multipart files (mainImage and galleryImages) in parallel
    const files = req.files || [];
    if (files.length > 0) {
      const uploadPromises = files.map(async (file) => {
        try {
          const url = await uploadToCloudinary(file.buffer, "products", {
            mimeType: file.mimetype,
            resourceType: "image",
          });
          return { fieldname: file.fieldname, url };
        } catch (err) {
          logger.error("Cloudinary upload failed during update", {
            scope: "updateProduct",
            error: err,
          });
          return null;
        }
      });

      const uploadResults = await Promise.all(uploadPromises);
      const galleryUrls = [];
      for (const result of uploadResults) {
        if (!result) continue;
        if (result.fieldname === "mainImage") {
          productData.mainImage = result.url;
        } else if (result.fieldname === "galleryImages") {
          galleryUrls.push(result.url);
        }
      }
      if (galleryUrls.length > 0) {
        productData.galleryImages = galleryUrls;
      }
    }

    // Parse JSON fields
    if (typeof productData.variants === "string") {
      try {
        productData.variants = JSON.parse(productData.variants);
      } catch (e) {
        logger.error("Failed to parse variants JSON during update", {
          scope: "updateProduct",
          error: e,
        });
      }
    }
    if (typeof productData.tags === "string" && productData.tags.startsWith("[")) {
      try {
        productData.tags = JSON.parse(productData.tags);
      } catch (e) {
        // Not JSON, keep as is
      }
    }

    // Admin bypasses sellerId check
    const query = role === "admin" ? { _id: id } : { _id: id, sellerId };
    const product = await Product.findOne(query);

    if (!product) {
      return handleResponse(res, 404, "Product not found or unauthorized");
    }

    if (productData.slug !== undefined && String(productData.slug).trim() !== "") {
      productData.slug = await generateUniqueSlug(productData.slug, id);
    } else if (!product.slug) {
      const slugInput = productData.name || product.name || "product";
      productData.slug = await generateUniqueSlug(slugInput, id);
    } else {
      delete productData.slug;
    }

    if (productData.metaTitle !== undefined) {
      productData.metaTitle =
        typeof productData.metaTitle === "string"
          ? productData.metaTitle.trim()
          : "";
    }

    if (productData.metaDescription !== undefined) {
      productData.metaDescription =
        typeof productData.metaDescription === "string"
          ? productData.metaDescription.trim()
          : "";
    }

    if (productData.seoKeywords !== undefined) {
      if (typeof productData.seoKeywords === "string") {
        try {
          const parsed = JSON.parse(productData.seoKeywords);
          productData.seoKeywords = Array.isArray(parsed)
            ? parsed
            : productData.seoKeywords.split(",");
        } catch (e) {
          productData.seoKeywords = productData.seoKeywords.split(",");
        }
      }
      if (Array.isArray(productData.seoKeywords)) {
        productData.seoKeywords = Array.from(
          new Set(
            productData.seoKeywords
              .map((k) => (typeof k === "string" ? k.trim() : ""))
              .filter((k) => k.length > 0)
          )
        );
      } else {
        productData.seoKeywords = [];
      }
    }

    if (productData.description !== undefined) {
      productData.description =
        typeof productData.description === "string"
          ? productData.description.trim()
          : productData.description || "";
    }

    const skuBaseName = productData.name || product.name;
    if (!productData.sku || String(productData.sku).trim() === "") {
      if (!product.sku) {
        productData.sku = await generateUniqueSku(skuBaseName, 1, id);
      }
    } else {
      productData.sku = await generateUniqueSku(productData.sku, 1, id);
    }

    applyMediaFields(productData, product);
    await handleBase64Images(productData);
    normalizeMeatAttributes(productData);
    normalizeProductUnitsAndScheduling(productData);

    if (productData.categoryId || productData.subcategoryId) {
      const hierarchyCheck = await validateCategoryHierarchy({
        headerId: productData.headerId || product.headerId,
        categoryId: productData.categoryId || product.categoryId,
        subcategoryId: productData.subcategoryId || product.subcategoryId,
      });
      if (!hierarchyCheck.valid) {
        return handleResponse(res, 400, hierarchyCheck.message);
      }
    }

    if (typeof productData.tags === "string") {
      productData.tags = productData.tags.split(",").map((tag) => tag.trim());
    }

    if (typeof productData.variants === "string") {
      try {
        productData.variants = JSON.parse(productData.variants);
      } catch (e) {
        // keep existing if invalid?
      }
    }

    if (Array.isArray(productData.variants)) {
      productData.variants = await Promise.all(
        productData.variants.map(async (variant, idx) => {
          const variantSku = variant?.sku && String(variant.sku).trim()
            ? variant.sku
            : makeProductSku(skuBaseName, idx + 1);
          return {
            ...variant,
            sku: await generateUniqueSku(variantSku, 1, id),
          };
        })
      );
    }

    let moderationUpdate = {};
    let successMessage = "Product updated successfully";

    if (role === "admin") {
      moderationUpdate = buildAdminApprovedModerationUpdate(req.user?.id || null);
    } else {
      const approvalConfig = await getProductApprovalConfig();
      if (approvalConfig.sellerEditRequiresApproval) {
        moderationUpdate = buildSellerPendingModerationUpdate();
        successMessage = "Product changes submitted for admin approval";
      } else {
        moderationUpdate = buildSellerApprovedModerationUpdate();
      }
    }
    Object.assign(productData, moderationUpdate);

    const updatedProduct = await Product.findByIdAndUpdate(
      id,
      { $set: productData },
      { new: true, runValidators: true },
    );
    
    // Every store sells its own copy of a catalogue product (matched by name).
    // Admin content edits (name, photos, description, SEO, category...) apply
    // to every copy; price, stock and switches stay per store.
    let copiesUpdated = 0;
    if (role === "admin" && String(req.body?.applyToAllStores ?? "true") !== "false" && updatedProduct) {
      try {
        copiesUpdated = await propagateCatalogContent(product.name, updatedProduct);
      } catch (propagateErr) {
        logger.error("Catalog content propagation failed", { scope: "updateProduct", error: propagateErr });
      }
    }

    // Enqueue search indexing asynchronously
    await enqueueProductIndex(id);
    await invalidate(`cache:catalog:product:${id}`);
    if (product?.slug) await invalidate(`cache:catalog:product:${product.slug}`);
    if (updatedProduct?.slug) await invalidate(`cache:catalog:product:${updatedProduct.slug}`);

    try {
      await invalidate(buildKey("catalog", "productList", "*"));
      await invalidate("cache:offersections:public:*");
      await invalidate("cache:search:*");
      await invalidate("cache:sellers:nearby:*");
    } catch (cacheErr) {
      logger.error("Cache invalidation error", {
        scope: "updateProduct",
        error: cacheErr,
      });
    }

    return handleResponse(
      res,
      200,
      copiesUpdated > 0 ? `${successMessage} (also applied to ${copiesUpdated} other store${copiesUpdated === 1 ? "" : "s"})` : successMessage,
      normalizeProductDocumentModeration(updatedProduct?.toObject?.() || updatedProduct),
    );
  } catch (error) {
    logger.error("Update Product Error", { scope: "updateProduct", error });
    if (error.name === "ValidationError") {
      return handleResponse(
        res,
        400,
        Object.values(error.errors)
          .map((e) => e.message)
          .join(", "),
      );
    }
    if (error.name === "CastError") {
      return handleResponse(res, 400, `Invalid ${error.path}: ${error.value}`);
    }
    if (error.code === 11000) {
      return handleResponse(res, 400, "Slug or SKU already exists");
    }
    return handleResponse(res, 500, error.message);
  }
};

/* Fields that describe WHAT a catalogue product is (same in every store). */
const CATALOG_CONTENT_FIELDS = [
  "name", "description", "metaTitle", "metaDescription", "seoKeywords",
  "mainImage", "galleryImages", "headerId", "categoryId", "subcategoryId",
  "tags", "brand", "weight", "unit", "unitValue", "cutType", "boneType",
  "skinType", "freshness", "orderIncrement", "minOrderQty", "maxOrderQty",
  "avgKgPerAnimal",
];

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Copy the catalogue content of `source` onto every other store's copy of the
 * product named `previousName` (case-insensitive). Returns how many changed.
 */
async function propagateCatalogContent(previousName, source) {
  const name = String(previousName || "").trim();
  if (!name) return 0;
  const update = {};
  for (const field of CATALOG_CONTENT_FIELDS) {
    if (source[field] !== undefined) update[field] = source[field];
  }
  const copies = await Product.find({
    _id: { $ne: source._id },
    name: { $regex: `^\\s*${escapeRegex(name)}\\s*$`, $options: "i" },
  }).select("_id slug").lean();
  if (!copies.length) return 0;
  await Product.updateMany({ _id: { $in: copies.map((c) => c._id) } }, { $set: update });
  for (const copy of copies) {
    await enqueueProductIndex(String(copy._id)).catch(() => {});
    await invalidate(`cache:catalog:product:${copy._id}`).catch(() => {});
    if (copy.slug) await invalidate(`cache:catalog:product:${copy.slug}`).catch(() => {});
  }
  return copies.length;
}

/* ===============================
   DELETE PRODUCT
================================ */
export const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const sellerId = req.user.id;
    const role = req.user.role;

    const query = role === "admin" ? { _id: id } : { _id: id, sellerId };
    const product = await Product.findOneAndDelete(query);

    if (!product) {
      return handleResponse(res, 404, "Product not found or unauthorized");
    }
    
    // Enqueue search index removal asynchronously
    await enqueueProductRemoval(id);
    await invalidate(`cache:catalog:product:${id}`);
    if (product?.slug) await invalidate(`cache:catalog:product:${product.slug}`);

    try {
      await invalidate(buildKey("catalog", "productList", "*"));
      await invalidate("cache:offersections:public:*");
      await invalidate("cache:search:*");
      await invalidate("cache:sellers:nearby:*");
    } catch (cacheErr) {
      logger.error("Cache invalidation error", {
        scope: "deleteProduct",
        error: cacheErr,
      });
    }

    return handleResponse(res, 200, "Product deleted successfully");
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   GET SINGLE PRODUCT
================================ */
export const getProductById = async (req, res) => {
  try {
    const { id } = req.params;
    const enforceRadius = isCustomerVisibilityRequest(req);

    let nearbySellerSet = null;
    const coords = parseCustomerCoordinates(req.query || {});
    if (enforceRadius && coords.valid) {
      const nearbySellerIds = await getNearbySellerIdsForCustomer(
        coords.lat,
        coords.lng,
      );
      // Empty set = no outlet delivers here, so every product is unavailable.
      nearbySellerSet = new Set(nearbySellerIds.map(String));
    }

    const isObjectId = mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === id;
    const lookupQuery = isObjectId
      ? { $or: [{ _id: id }, { slug: String(id).toLowerCase() }] }
      : { slug: String(id).toLowerCase() };

    const cacheKey = buildKey("catalog", "product", id);
    const product = await getOrSet(
      cacheKey,
      async () =>
        Product.findOne(lookupQuery)
          .select(
            "name slug metaTitle metaDescription seoKeywords description sku price salePrice stock lowStockAlert brand weight mainImage galleryImages headerId categoryId subcategoryId sellerId status approvalStatus approvalRequestedAt approvalReviewedAt approvalReviewedBy approvalNote lastSubmittedByRole isFeatured variants isAvailable stockMode priceOverride createdAt",
          )
          .populate("headerId", "name")
          .populate("categoryId", "name")
          .populate("subcategoryId", "name")
          .populate("sellerId", "shopName isOnline isManualOverride adminClosed storeHours holidays isActive applicationStatus")
          .lean(),
      getTTL("product"),
    );

    if (!product) {
      return handleResponse(res, 404, "Product not found");
    }

    if (product?.sellerId && typeof product.sellerId === "object") {
      product.sellerId.isStoreOpen = getSellerCurrentOpenStatus(product.sellerId);
      product.isStoreOpen = product.sellerId.isStoreOpen;
    } else {
      product.isStoreOpen = true;
    }

    if (enforceRadius) {
      const approvalState = resolveProductApprovalStatus(product);
      if (product.status !== "active" || approvalState !== PRODUCT_APPROVAL_STATUS.APPROVED) {
        return handleResponse(res, 404, "Product not found");
      }
    }

    if (enforceRadius && nearbySellerSet) {
      const sellerIdForProduct = String(product?.sellerId?._id || product?.sellerId);
      if (!nearbySellerSet.has(sellerIdForProduct)) {
        return handleResponse(res, 404, "Product not available in your area");
      }
    }

    if (enforceRadius && (await isProductHiddenForItsStore(product))) {
      return handleResponse(res, 404, "Product not available in your area");
    }

    return handleResponse(
      res,
      200,
      "Product details fetched",
      normalizeProductDocumentModeration(product),
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ADMIN MODERATION LIST
================================ */
export const getModerationProducts = async (req, res) => {
  try {
    const {
      approvalStatus = "all",
      status = "all",
      seoStatus = "all",
      search = "",
      sellerId,
      category,
      categoryId,
      subcategory,
      subcategoryId,
      header,
      headerId,
      sort = "newest",
    } = req.query;
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 100,
    });

    const baseQuery = {};
    if (status && status !== "all") {
      baseQuery.status = status;
    }
    if (sellerId && sellerId !== "all") {
      baseQuery.sellerId = sellerId;
    }

    const finalHeaderId = header || headerId;
    const finalCategoryId = category || categoryId;
    const finalSubcategoryId = subcategory || subcategoryId;
    if (finalHeaderId && finalHeaderId !== "all") {
      baseQuery.headerId = finalHeaderId;
    }
    if (finalCategoryId && finalCategoryId !== "all") {
      baseQuery.categoryId = finalCategoryId;
    }
    if (finalSubcategoryId && finalSubcategoryId !== "all") {
      baseQuery.subcategoryId = finalSubcategoryId;
    }

    if (search && String(search).trim()) {
      const term = String(search).trim();
      if (isProductTextSearchEnabled() && term.length >= 3) {
        baseQuery.$text = { $search: term };
      } else {
        // P3-5: same substring semantics, now safely escaped.
        const safe = buildSearchRegex(term, { anchored: false });
        baseQuery.$or = [
          { name: safe },
          { slug: safe },
          { sku: safe },
          { metaTitle: safe },
          { seoKeywords: safe },
        ];
      }
    }

    let moderatedQuery = { ...baseQuery };
    const approvalFilter = buildApprovalStatusFilter(approvalStatus);
    if (Object.keys(approvalFilter).length > 0) {
      moderatedQuery = { $and: [moderatedQuery, approvalFilter] };
    }

    const seoCompleteCondition = {
      metaTitle: { $exists: true, $nin: [null, ""] },
      metaDescription: { $exists: true, $nin: [null, ""] },
      slug: { $exists: true, $nin: [null, ""] },
    };
    const seoIncompleteCondition = {
      $or: [
        { metaTitle: { $in: [null, ""] } },
        { metaTitle: { $exists: false } },
        { metaDescription: { $in: [null, ""] } },
        { metaDescription: { $exists: false } },
        { slug: { $in: [null, ""] } },
        { slug: { $exists: false } },
      ],
    };

    if (seoStatus === "complete") {
      moderatedQuery = { $and: [moderatedQuery, seoCompleteCondition] };
    } else if (seoStatus === "incomplete") {
      moderatedQuery = { $and: [moderatedQuery, seoIncompleteCondition] };
    }

    const sortMap = {
      newest: { createdAt: -1 },
      oldest: { createdAt: 1 },
      "name-asc": { name: 1, createdAt: -1 },
      "name-desc": { name: -1, createdAt: -1 },
      "price-asc": { price: 1, createdAt: -1 },
      "price-desc": { price: -1, createdAt: -1 },
    };
    const sortQuery = sortMap[String(sort || "newest").toLowerCase()] || sortMap.newest;

    const catalogPage = String(sort).toLowerCase() === "catalog"
      ? await getCatalogOrderPage(moderatedQuery, skip, limit)
      : null;

    const [
      items,
      total,
      allCount,
      pendingCount,
      approvedCount,
      rejectedCount,
      seoCompleteCount,
      seoIncompleteCount,
    ] = await Promise.all([
      Product.find(catalogPage ? catalogPage.filter : moderatedQuery)
        .select(
          "name slug metaTitle metaDescription seoKeywords description sku price salePrice stock lowStockAlert brand weight mainImage galleryImages headerId categoryId subcategoryId sellerId status approvalStatus approvalRequestedAt approvalReviewedAt approvalReviewedBy approvalNote lastSubmittedByRole isFeatured variants isAvailable stockMode priceOverride createdAt",
        )
        .populate("headerId", "name")
        .populate("categoryId", "name")
        .populate("subcategoryId", "name")
        .populate("sellerId", "shopName name")
        .populate("approvalReviewedBy", "name email")
        .sort(sortQuery)
        .skip(catalogPage ? 0 : skip)
        .limit(limit)
        .lean(),
      Product.countDocuments(moderatedQuery),
      Product.countDocuments(baseQuery),
      Product.countDocuments({
        ...baseQuery,
        approvalStatus: PRODUCT_APPROVAL_STATUS.PENDING,
      }),
      Product.countDocuments({
        $and: [
          { ...baseQuery },
          buildApprovalStatusFilter(PRODUCT_APPROVAL_STATUS.APPROVED),
        ],
      }),
      Product.countDocuments({
        ...baseQuery,
        approvalStatus: PRODUCT_APPROVAL_STATUS.REJECTED,
      }),
      Product.countDocuments({
        ...baseQuery,
        ...seoCompleteCondition,
      }),
      Product.countDocuments({
        ...baseQuery,
        ...seoIncompleteCondition,
      }),
    ]);

    return handleResponse(res, 200, "Moderation products fetched", {
      items: normalizeProductListModeration(catalogPage ? catalogPage.reorder(items) : items),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
      counts: {
        all: allCount,
        pending: pendingCount,
        approved: approvedCount,
        rejected: rejectedCount,
        seoComplete: seoCompleteCount,
        seoIncomplete: seoIncompleteCount,
      },
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   ADMIN MODERATION ACTIONS
================================ */
export const approveProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const note = req.body?.approvalNote ?? req.body?.note ?? "";
    const moderationUpdate = buildAdminApprovedModerationUpdate(
      req.user?.id || null,
      note,
    );

    const updated = await Product.findByIdAndUpdate(
      id,
      { $set: moderationUpdate },
      { new: true, runValidators: true },
    )
      .populate("headerId", "name")
      .populate("categoryId", "name")
      .populate("subcategoryId", "name")
      .populate("sellerId", "shopName name")
      .populate("approvalReviewedBy", "name email");

    if (!updated) {
      return handleResponse(res, 404, "Product not found");
    }

    await enqueueProductIndex(id);
    await invalidate(`cache:catalog:product:${id}`);
    await invalidate(buildKey("catalog", "productList", "*"));
    await invalidate("cache:offersections:public:*");

    return handleResponse(
      res,
      200,
      "Product approved successfully",
      normalizeProductDocumentModeration(updated?.toObject?.() || updated),
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const rejectProduct = async (req, res) => {
  try {
    const { id } = req.params;
    const note = req.body?.approvalNote ?? req.body?.note ?? "";
    const moderationUpdate = buildAdminRejectedModerationUpdate(
      req.user?.id || null,
      note,
    );

    const updated = await Product.findByIdAndUpdate(
      id,
      { $set: moderationUpdate },
      { new: true, runValidators: true },
    )
      .populate("headerId", "name")
      .populate("categoryId", "name")
      .populate("subcategoryId", "name")
      .populate("sellerId", "shopName name")
      .populate("approvalReviewedBy", "name email");

    if (!updated) {
      return handleResponse(res, 404, "Product not found");
    }

    await enqueueProductIndex(id);
    await invalidate(`cache:catalog:product:${id}`);
    await invalidate(buildKey("catalog", "productList", "*"));
    await invalidate("cache:offersections:public:*");

    return handleResponse(
      res,
      200,
      "Product rejected successfully",
      normalizeProductDocumentModeration(updated?.toObject?.() || updated),
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/* ===============================
   BULK CREATE PRODUCTS
================================ */
export const bulkCreateProducts = async (req, res) => {
  try {
    const role = String(req.user?.role || "").toLowerCase();
    const { products } = req.body;

    if (!Array.isArray(products) || products.length === 0) {
      return handleResponse(res, 400, "Please provide an array of products");
    }

    const createdProducts = [];
    const errors = [];
    const validPreparedItems = [];

    const approvalConfig = await getProductApprovalConfig();

    // 1. Validation & Data Normalization Phase
    for (let index = 0; index < products.length; index++) {
      const rawProduct = products[index];
      try {
        const productData = { ...rawProduct };
        stripRestrictedModerationFields(productData);

        if (role === "admin") {
          if (!productData.sellerId) {
            errors.push({ index, error: "sellerId is required for admin-created products" });
            continue;
          }
        } else {
          productData.sellerId = req.user.id;
        }

        if (!productData.name) {
          errors.push({ index, error: "Product name is required" });
          continue;
        }

        if (!productData.headerId) {
          errors.push({ index, error: "Main Group (headerId) is required" });
          continue;
        }
        if (!productData.categoryId) {
          errors.push({ index, error: "Specific Category (categoryId) is required" });
          continue;
        }
        if (!productData.subcategoryId) {
          errors.push({ index, error: "Sub-Category (subcategoryId) is required" });
          continue;
        }

        const basePrice = Number(productData.price);
        const baseStock = Number(productData.stock);

        if (isNaN(basePrice) || basePrice < 0) {
          errors.push({ index, error: "Valid price is required" });
          continue;
        }
        if (isNaN(baseStock) || baseStock < 0) {
          errors.push({ index, error: "Valid stock is required" });
          continue;
        }

        productData.description = typeof productData.description === "string"
          ? productData.description.trim()
          : productData.description || "";

        applyMediaFields(productData);

        if (typeof productData.tags === "string") {
          productData.tags = productData.tags.split(",").map((t) => t.trim()).filter(Boolean);
        }

        if (typeof productData.variants === "string") {
          try {
            productData.variants = JSON.parse(productData.variants);
          } catch {
            productData.variants = [];
          }
        }

        if (!Array.isArray(productData.variants) || productData.variants.length === 0) {
          productData.variants = [{
            name: "Default",
            price: basePrice,
            salePrice: Number(productData.salePrice) || 0,
            stock: baseStock,
            sku: productData.sku
          }];
        } else {
          productData.variants = productData.variants.map((variant) => ({
            ...variant,
            price: Number(variant.price) || basePrice,
            salePrice: Number(variant.salePrice) || 0,
            stock: Number(variant.stock) || 0,
          }));
        }

        let moderationUpdate = {};
        if (role === "admin") {
          moderationUpdate = buildAdminApprovedModerationUpdate(req.user?.id || null);
        } else {
          if (approvalConfig.sellerCreateRequiresApproval) {
            moderationUpdate = buildSellerPendingModerationUpdate();
          } else {
            moderationUpdate = buildSellerApprovedModerationUpdate();
          }
        }
        Object.assign(productData, moderationUpdate);

        validPreparedItems.push({ index, productData, basePrice, baseStock });
      } catch (err) {
        errors.push({ index, error: err.message });
      }
    }

    if (validPreparedItems.length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid products provided.",
        results: [],
        errors
      });
    }

    // 2. Batch Cloudinary Image Upload (Chunked Concurrency)
    const itemsToUpload = validPreparedItems.filter(item => 
      item.productData.mainImage && String(item.productData.mainImage).startsWith("data:image/")
    );
    const CHUNK_SIZE = 5;
    for (let i = 0; i < itemsToUpload.length; i += CHUNK_SIZE) {
      const chunk = itemsToUpload.slice(i, i + CHUNK_SIZE);
      await Promise.all(chunk.map(async (item) => {
        try {
          const base64Data = item.productData.mainImage.split(",")[1];
          const mimeType = item.productData.mainImage.split(";")[0].split(":")[1];
          const buffer = Buffer.from(base64Data, "base64");
          const uploadedUrl = await uploadToCloudinary(buffer, "products", {
            mimeType,
            resourceType: "image",
          });
          item.productData.mainImage = uploadedUrl;
        } catch (uploadErr) {
          // fail-soft
        }
      }));
    }

    // 3. Batch Slug and SKU Resolution
    const baseSlugCandidates = [];
    const baseSkuCandidates = [];

    validPreparedItems.forEach((item) => {
      const p = item.productData;
      const rawSlugTarget = p.slug && p.slug.trim() ? p.slug : p.name;
      const baseSlug = slugify(rawSlugTarget);
      p._baseSlug = baseSlug;
      baseSlugCandidates.push(baseSlug);

      const rawSkuTarget = p.sku && String(p.sku).trim() ? p.sku : p.name;
      const baseSku = String(rawSkuTarget).includes("-") ? String(rawSkuTarget).trim() : makeProductSku(p.name, 1);
      p._baseSku = baseSku;
      baseSkuCandidates.push(baseSku);

      p.variants.forEach((variant, vIdx) => {
        const vRawSku = variant?.sku && String(variant.sku).trim() ? variant.sku : makeProductSku(p.name, vIdx + 1);
        const vBaseSku = String(vRawSku).includes("-") ? String(vRawSku).trim() : makeProductSku(p.name, vIdx + 1);
        variant._baseSku = vBaseSku;
        baseSkuCandidates.push(vBaseSku);
      });
    });

    const uniqueBaseSlugs = Array.from(new Set(baseSlugCandidates));
    const uniqueBaseSkus = Array.from(new Set(baseSkuCandidates));

    const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const existingSlugDocs = uniqueBaseSlugs.length > 0 ? await Product.find({
      $or: uniqueBaseSlugs.map(s => ({ slug: new RegExp(`^${escapeRegex(s)}(-\\d+)?$`, "i") }))
    }).select("slug").lean() : [];

    const existingSkuDocs = uniqueBaseSkus.length > 0 ? await Product.find({
      $or: uniqueBaseSkus.map(s => ({ sku: new RegExp(`^${escapeRegex(s)}(-\\d+)?$`, "i") }))
    }).select("sku").lean() : [];

    const usedSlugs = new Set(existingSlugDocs.map(d => String(d.slug).toLowerCase()));
    const usedSkus = new Set(existingSkuDocs.map(d => String(d.sku).toLowerCase()));

    validPreparedItems.forEach((item) => {
      const p = item.productData;
      
      let slug = p._baseSlug;
      let slugCount = 1;
      while (usedSlugs.has(slug.toLowerCase())) {
        slug = `${p._baseSlug}-${slugCount++}`;
      }
      usedSlugs.add(slug.toLowerCase());
      p.slug = slug;
      delete p._baseSlug;

      let sku = p._baseSku;
      let skuCount = 1;
      while (usedSkus.has(sku.toLowerCase())) {
        sku = `${p._baseSku}-${skuCount++}`;
      }
      usedSkus.add(sku.toLowerCase());
      p.sku = sku;
      delete p._baseSku;

      p.variants = p.variants.map((v) => {
        let vSku = v._baseSku;
        let vSkuCount = 1;
        while (usedSkus.has(vSku.toLowerCase())) {
          vSku = `${v._baseSku}-${vSkuCount++}`;
        }
        usedSkus.add(vSku.toLowerCase());
        const finalVariant = { ...v, sku: vSku };
        delete finalVariant._baseSku;
        return finalVariant;
      });
    });

    // 4. Batch MongoDB Document Insertion
    const docsToInsert = validPreparedItems.map(item => item.productData);
    let insertedDocs = [];
    try {
      insertedDocs = await Product.insertMany(docsToInsert, { ordered: false });
    } catch (insertErr) {
      if (insertErr.insertedDocs && insertErr.insertedDocs.length > 0) {
        insertedDocs = insertErr.insertedDocs;
      }
      logger.error("Bulk insert partially failed", { error: insertErr.message });
    }

    // 5. Batch Search Queue & Cache Invalidation
    if (insertedDocs.length > 0) {
      await Promise.all(
        insertedDocs.map(async (doc) => {
          try {
            await enqueueProductIndex(doc._id.toString());
            await invalidate(`cache:catalog:product:${doc._id.toString()}`);
          } catch (e) {
            // ignore async side-effect failure
          }
        })
      );
      createdProducts.push(...insertedDocs);
    }

    try {
      await invalidate(buildKey("catalog", "productList", "*"));
      await invalidate("cache:offersections:public:*");
    } catch (cacheErr) {
      logger.error("Bulk upload cache invalidation error", { error: cacheErr });
    }

    return res.status(createdProducts.length > 0 ? 201 : 400).json({
      success: createdProducts.length > 0,
      message: `Successfully created ${createdProducts.length} out of ${products.length} products.`,
      results: createdProducts,
      errors
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

