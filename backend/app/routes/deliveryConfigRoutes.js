import express from "express";
import {
  verifyToken,
  allowRoles,
  requireAdminPermission,
  requireApprovedSeller,
} from "../middleware/authMiddleware.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
import {
  adminListCityDelivery,
  adminUpdateCityDelivery,
  adminTestProvider,
  sellerGetCityDelivery,
  sellerUpdateCityDelivery,
  retryThirdPartyDispatch,
  refreshThirdPartyStatus,
  delhiveryWebhook,
} from "../controller/deliveryConfigController.js";

/* Mounted at /api/admin/delivery-config */
export const deliveryConfigAdminRouter = express.Router();
deliveryConfigAdminRouter.use(verifyToken);
deliveryConfigAdminRouter.get(
  "/cities",
  requireAdminPermission(ADMIN_PERMISSIONS.DELIVERY_VIEW, ADMIN_PERMISSIONS.DELIVERY_MANAGE, ADMIN_PERMISSIONS.SETTINGS_MANAGE),
  adminListCityDelivery,
);
deliveryConfigAdminRouter.put(
  "/cities/:city",
  requireAdminPermission(ADMIN_PERMISSIONS.DELIVERY_MANAGE, ADMIN_PERMISSIONS.SETTINGS_MANAGE),
  adminUpdateCityDelivery,
);
deliveryConfigAdminRouter.post(
  "/providers/:provider/test",
  requireAdminPermission(ADMIN_PERMISSIONS.DELIVERY_MANAGE, ADMIN_PERMISSIONS.SETTINGS_MANAGE),
  adminTestProvider,
);
deliveryConfigAdminRouter.post(
  "/orders/:orderId/retry",
  requireAdminPermission(ADMIN_PERMISSIONS.ORDERS_MANAGE, ADMIN_PERMISSIONS.DELIVERY_MANAGE),
  retryThirdPartyDispatch,
);
deliveryConfigAdminRouter.post(
  "/orders/:orderId/refresh",
  requireAdminPermission(ADMIN_PERMISSIONS.ORDERS_VIEW, ADMIN_PERMISSIONS.ORDERS_MANAGE, ADMIN_PERMISSIONS.DELIVERY_MANAGE),
  refreshThirdPartyStatus,
);

/* Mounted at /api/seller/delivery-config — a seller manages their own city only */
export const deliveryConfigSellerRouter = express.Router();
deliveryConfigSellerRouter.use(verifyToken, allowRoles("seller"), requireApprovedSeller);
deliveryConfigSellerRouter.get("/", sellerGetCityDelivery);
deliveryConfigSellerRouter.put("/", sellerUpdateCityDelivery);
deliveryConfigSellerRouter.post("/orders/:orderId/retry", retryThirdPartyDispatch);
deliveryConfigSellerRouter.post("/orders/:orderId/refresh", refreshThirdPartyStatus);

/* Mounted at /api/webhooks/delhivery — called by Delhivery, authenticated by X-Api-Key */
export const delhiveryWebhookRouter = express.Router();
delhiveryWebhookRouter.post("/", delhiveryWebhook);
