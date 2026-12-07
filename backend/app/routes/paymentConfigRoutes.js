import express from "express";
import {
  verifyToken,
  allowRoles,
  requireAdminPermission,
  requireApprovedSeller,
} from "../middleware/authMiddleware.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
import {
  adminListCityPayment,
  adminUpdateCityPayment,
  sellerGetCityPayment,
  sellerUpdateCityPayment,
} from "../controller/paymentConfigController.js";

/* Mounted at /api/admin/payment-config — COD on/off and max COD kg per city */
export const paymentConfigAdminRouter = express.Router();
paymentConfigAdminRouter.use(verifyToken);
paymentConfigAdminRouter.get(
  "/cities",
  requireAdminPermission(ADMIN_PERMISSIONS.DELIVERY_VIEW, ADMIN_PERMISSIONS.DELIVERY_MANAGE, ADMIN_PERMISSIONS.SETTINGS_MANAGE),
  adminListCityPayment,
);
paymentConfigAdminRouter.put(
  "/cities/:city",
  requireAdminPermission(ADMIN_PERMISSIONS.DELIVERY_MANAGE, ADMIN_PERMISSIONS.SETTINGS_MANAGE),
  adminUpdateCityPayment,
);

/* Mounted at /api/seller/payment-config — a seller manages their own city only */
export const paymentConfigSellerRouter = express.Router();
paymentConfigSellerRouter.use(verifyToken, allowRoles("seller"), requireApprovedSeller);
paymentConfigSellerRouter.get("/", sellerGetCityPayment);
paymentConfigSellerRouter.put("/", sellerUpdateCityPayment);
