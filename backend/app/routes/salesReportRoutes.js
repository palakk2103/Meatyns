import express from "express";
import {
  verifyToken,
  allowRoles,
  requireApprovedSeller,
  requireAdminPermission,
} from "../middleware/authMiddleware.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
import {
  getSellerSalesReport,
  getAdminSalesReport,
  listSalesReportSellers,
} from "../controller/salesReportController.js";

/* Mounted at /api/seller/sales-report */
export const salesReportSellerRouter = express.Router();
salesReportSellerRouter.use(verifyToken, allowRoles("seller"), requireApprovedSeller);
salesReportSellerRouter.get("/", getSellerSalesReport);

/* Mounted at /api/admin/sales-report */
export const salesReportAdminRouter = express.Router();
const canView = requireAdminPermission(
  ADMIN_PERMISSIONS.DASHBOARD_VIEW,
  ADMIN_PERMISSIONS.ORDERS_VIEW,
  ADMIN_PERMISSIONS.STOCK_MANAGE,
);
salesReportAdminRouter.use(verifyToken);
salesReportAdminRouter.get("/", canView, getAdminSalesReport);
salesReportAdminRouter.get("/sellers", canView, listSalesReportSellers);
