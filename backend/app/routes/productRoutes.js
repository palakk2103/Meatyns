import express from "express";
import {
    getProducts,
    getSellerProducts,
    createProduct,
    updateProduct,
    deleteProduct,
    getProductById,
    getModerationProducts,
    approveProduct,
    rejectProduct,
    bulkCreateProducts,
    getLocationServiceability,
} from "../controller/productController.js";
import {
    getSellerAvailabilityList,
    getAdminSellerProducts,
    setProductAvailability,
    setProductInventory,
} from "../controller/productAvailabilityController.js";
import { resetToCityPrice } from "../controller/cityPricingController.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
// [DISABLED - seller stock] Sellers no longer change stock (admin sets it on
// Store Products). To restore the seller stock page, uncomment this import and
// the two routes marked "[DISABLED - seller stock]" below.
// import { adjustStock, getStockHistory } from "../controller/stockController.js";
import {
    verifyToken,
    allowRoles,
    optionalVerifyToken,
    requireApprovedSeller,
    requireAdminPermission,
} from "../middleware/authMiddleware.js";
import multer from "multer";

const storage = multer.memoryStorage();
const upload = multer({ storage });

const router = express.Router();

// Public routes with optional auth (to detect admin/seller vs customer)
router.get("/", optionalVerifyToken, getProducts);
router.get("/serviceability", getLocationServiceability);

// Seller protected routes
router.get("/seller/me", verifyToken, allowRoles("seller"), requireApprovedSeller, getSellerProducts);
// [DISABLED - seller stock] Sellers no longer see or change stock: only the
// ON/OFF switches below. Uncomment to give sellers stock access again.
// router.get("/stock-history", verifyToken, allowRoles("seller"), requireApprovedSeller, getStockHistory);
// router.post("/adjust-stock", verifyToken, allowRoles("seller"), requireApprovedSeller, adjustStock);
router.get("/seller/availability", verifyToken, allowRoles("seller"), requireApprovedSeller, getSellerAvailabilityList);
const canViewStock = requireAdminPermission(
    ADMIN_PERMISSIONS.STOCK_MANAGE,
    ADMIN_PERMISSIONS.PRODUCTS_VIEW,
    ADMIN_PERMISSIONS.PRODUCTS_MANAGE,
);
const canManageStock = requireAdminPermission(ADMIN_PERMISSIONS.STOCK_MANAGE, ADMIN_PERMISSIONS.PRODUCTS_MANAGE);
router.get("/admin/seller/:sellerId", verifyToken, canViewStock, getAdminSellerProducts);
router.patch("/:id/availability", verifyToken, allowRoles("seller", "admin"), requireApprovedSeller, setProductAvailability);
router.patch("/:id/inventory", verifyToken, canManageStock, setProductInventory);
router.post("/:id/reset-city-price", verifyToken, canManageStock, resetToCityPrice);
router.get("/moderation", verifyToken, allowRoles("admin"), getModerationProducts);
router.patch("/moderation/:id/approve", verifyToken, allowRoles("admin"), approveProduct);
router.patch("/moderation/:id/reject", verifyToken, allowRoles("admin"), rejectProduct);

router.post(
    "/bulk",
    verifyToken,
    // [DISABLED - seller product editing] was: allowRoles("seller", "admin"), requireApprovedSeller,
    allowRoles("admin"),
    bulkCreateProducts
);
router.post(
    "/seller/bulk",
    verifyToken,
    // [DISABLED - seller product editing] was: allowRoles("seller", "admin"), requireApprovedSeller,
    allowRoles("admin"),
    bulkCreateProducts
);

router.get("/:id", optionalVerifyToken, getProductById);

router.post(
    "/",
    verifyToken,
    // [DISABLED - seller product editing] was: allowRoles("seller", "admin"), requireApprovedSeller,
    allowRoles("admin"),
    upload.any(),
    createProduct
);

router.put(
    "/:id",
    verifyToken,
    // [DISABLED - seller product editing] was: allowRoles("seller", "admin"), requireApprovedSeller,
    allowRoles("admin"),
    upload.any(),
    updateProduct
);

router.delete(
    "/:id",
    verifyToken,
    // [DISABLED - seller product editing] was: allowRoles("seller", "admin"), requireApprovedSeller,
    allowRoles("admin"),
    deleteProduct
);

export default router;
