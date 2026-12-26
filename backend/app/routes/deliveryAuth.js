import express from "express";
import {
  signupDelivery,
  loginDelivery,
  verifyDeliveryOTP,
  loginDeliveryWithPassword,
  refreshDeliveryToken,
  logoutDelivery,
  getDeliveryProfile,
  updateDeliveryProfile,
  deleteDeliveryAccount,
  reuploadDocument,
} from "../controller/deliveryAuthController.js";
import {
  getDeliveryStats,
  getDeliveryEarnings,
  getDeliveryCodCashSummary,
  // [DISABLED - COD pay without payment]
  // submitDeliveryCodCashToAdmin,
  createDeliveryCodRemittance,
  verifyDeliveryCodRemittance,
  getMyDeliveryOrders,
  requestWithdrawal,
  updateDeliveryLocation,
} from "../controller/deliveryController.js";
import { getRiderWalletSummaryController } from "../controller/adminFinanceController.js";

import {
  verifyToken,
  allowRoles,
  requireApprovedDelivery,
} from "../middleware/authMiddleware.js";
import { authRouteRateLimiter, otpRouteRateLimiter } from "../middleware/securityMiddlewares.js";
import multer from "multer";

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage() });
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

router.post(
  "/send-signup-otp",
  authRouteRateLimiter,
  otpRouteRateLimiter,
  upload.any(),
  signupDelivery,
);
router.post("/send-login-otp", authRouteRateLimiter, otpRouteRateLimiter, loginDelivery);
router.post("/verify-otp", authRouteRateLimiter, otpRouteRateLimiter, verifyDeliveryOTP);
router.post("/login-password", authRouteRateLimiter, loginDeliveryWithPassword);
router.post("/refresh", refreshDeliveryToken);
router.post("/logout", logoutDelivery);

// Profile routes
router.get("/profile", verifyToken, getDeliveryProfile);
router.put("/profile", verifyToken, requireApprovedDelivery, updateDeliveryProfile);
router.post(
  "/documents/:key",
  verifyToken,
  allowRoles("delivery"),
  requireApprovedDelivery,
  documentUpload.single("file"),
  reuploadDocument,
);
router.delete("/profile", verifyToken, allowRoles("delivery"), deleteDeliveryAccount);
router.delete("/account", verifyToken, allowRoles("delivery"), deleteDeliveryAccount);
router.get("/stats", verifyToken, requireApprovedDelivery, getDeliveryStats);
router.get("/earnings", verifyToken, requireApprovedDelivery, getDeliveryEarnings);
router.get("/cod/summary", verifyToken, allowRoles("delivery"), requireApprovedDelivery, getDeliveryCodCashSummary);
// [DISABLED - COD pay without payment] marked cash as handed over with no payment.
// To restore: uncomment, and uncomment submitDeliveryCodCashToAdmin in deliveryController.js.
// router.post("/cod/pay", verifyToken, allowRoles("delivery"), requireApprovedDelivery, submitDeliveryCodCashToAdmin);
// Rider can pay COD cash to the admin online, or hand the cash to the
// order's outlet (routes/codCashRoutes.js) when it has no online money.
router.post("/cod/pay/create", verifyToken, allowRoles("delivery"), requireApprovedDelivery, createDeliveryCodRemittance);
router.post("/cod/pay/verify", verifyToken, allowRoles("delivery"), requireApprovedDelivery, verifyDeliveryCodRemittance);
router.get("/wallet/summary", verifyToken, allowRoles("delivery"), requireApprovedDelivery, getRiderWalletSummaryController);
router.get(
  "/order-history",
  verifyToken,
  allowRoles("delivery"),
  requireApprovedDelivery,
  getMyDeliveryOrders,
);
router.post("/request-withdrawal", verifyToken, requireApprovedDelivery, requestWithdrawal);
router.post("/location", verifyToken, requireApprovedDelivery, updateDeliveryLocation);

// NOTE: Delivery-completion OTP generation/validation lives on the
// canonical workflow routes:
//   POST /orders/workflow/:orderId/otp/request
//   POST /orders/workflow/:orderId/otp/verify
// The previous /delivery/orders/:orderId/(generate|validate)-otp
// endpoints were removed once the workflow state machine became the
// single source of truth (see backend/app/services/orderWorkflowService.js
// requestHandoffOtpAtomic / verifyHandoffOtpAndDeliver).

export default router;
