import express from "express";
import {
    signupSeller,
    loginSeller,
    sendSellerSignupOtp,
    verifySellerSignupOtp,
    sendSellerLoginOtp,
    verifySellerLoginOtp,
    refreshSellerToken,
    logoutSeller,
} from "../controller/sellerAuthController.js";
import { getSellerProfile, updateSellerProfile, updateSellerDocuments, viewSellerDocument, deleteSellerAccount, requestWithdrawal, getSellerBankDetails, updateSellerBankDetails, getNearbySellers, toggleStoreStatus, updateStoreHours, updateStoreHolidays } from "../controller/sellerController.js";
import { getSellerStats, getSellerEarnings } from "../controller/sellerStatsController.js";
import { getSellerWalletSummaryController } from "../controller/adminFinanceController.js";
import { bulkCreateProducts } from "../controller/productController.js";
import { verifyToken, allowRoles, requireApprovedSeller } from "../middleware/authMiddleware.js";
import {
    authRouteRateLimiter,
    createContentLengthGuard,
    otpRouteRateLimiter,
} from "../middleware/securityMiddlewares.js";
import multer from "multer";

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });
const sellerOtpPayloadGuard = createContentLengthGuard(
    parseInt(process.env.AUTH_MAX_PAYLOAD_BYTES || "16384", 10),
    "Verification payload too large",
);

router.post(
    "/verification/send-otp",
    authRouteRateLimiter,
    otpRouteRateLimiter,
    sellerOtpPayloadGuard,
    sendSellerSignupOtp
);
router.post(
    "/verification/verify-otp",
    authRouteRateLimiter,
    otpRouteRateLimiter,
    sellerOtpPayloadGuard,
    verifySellerSignupOtp
);

router.post(
    "/signup",
    upload.any(),
    signupSeller
);
router.post("/login", authRouteRateLimiter, loginSeller);
router.post("/login-otp", authRouteRateLimiter, otpRouteRateLimiter, sendSellerLoginOtp);
router.post("/verify-login-otp", authRouteRateLimiter, otpRouteRateLimiter, verifySellerLoginOtp);
router.post("/refresh", refreshSellerToken);
router.post("/logout", logoutSeller);
router.get("/nearby", getNearbySellers);

// Profile routes
router.get(
    "/profile",
    verifyToken,
    allowRoles("seller"),
    getSellerProfile
);

router.put(
    "/profile",
    verifyToken,
    allowRoles("seller"),
    updateSellerProfile
);

router.put(
    "/profile/documents",
    verifyToken,
    allowRoles("seller"),
    upload.any(),
    updateSellerDocuments
);

router.get(
    "/profile/documents/:docKey/view",
    verifyToken,
    allowRoles("seller"),
    viewSellerDocument
);

router.delete(
    "/profile",
    verifyToken,
    allowRoles("seller"),
    deleteSellerAccount
);

router.delete(
    "/account",
    verifyToken,
    allowRoles("seller"),
    deleteSellerAccount
);

// Store status and operating hours
router.patch(
    "/store-status",
    verifyToken,
    allowRoles("seller"),
    toggleStoreStatus
);

router.put(
    "/store-hours",
    verifyToken,
    allowRoles("seller"),
    updateStoreHours
);

router.put(
    "/holidays",
    verifyToken,
    allowRoles("seller"),
    updateStoreHolidays
);

// Product Bulk Creation Alias under /seller/products/bulk
// [DISABLED - seller product editing] Admin only now: sellers no longer add or
// edit products. To restore, put back: allowRoles("seller", "admin"), requireApprovedSeller,
router.post(
    "/products/bulk",
    verifyToken,
    allowRoles("admin"),
    bulkCreateProducts
);

// Analytics & Financials
router.get("/stats", verifyToken, allowRoles("seller"), getSellerStats);
router.get("/earnings", verifyToken, allowRoles("seller"), getSellerEarnings);
router.get("/wallet/summary", verifyToken, allowRoles("seller"), getSellerWalletSummaryController);
router.post("/request-withdrawal", verifyToken, allowRoles("seller"), requestWithdrawal);
router.get("/bank-details", verifyToken, allowRoles("seller"), getSellerBankDetails);
router.put("/bank-details", verifyToken, allowRoles("seller"), updateSellerBankDetails);

export default router;
