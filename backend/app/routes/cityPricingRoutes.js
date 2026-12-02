import express from "express";
import { verifyToken, requireAdminPermission } from "../middleware/authMiddleware.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
import { getCityPricing, saveCityPrice } from "../controller/cityPricingController.js";

/* Mounted at /api/admin/city-pricing */
export const cityPricingAdminRouter = express.Router();
cityPricingAdminRouter.use(verifyToken);
cityPricingAdminRouter.get(
  "/",
  requireAdminPermission(ADMIN_PERMISSIONS.PRODUCTS_VIEW, ADMIN_PERMISSIONS.PRODUCTS_MANAGE),
  getCityPricing,
);
cityPricingAdminRouter.put("/", requireAdminPermission(ADMIN_PERMISSIONS.PRODUCTS_MANAGE), saveCityPrice);
