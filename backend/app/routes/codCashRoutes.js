import express from "express";
import {
  verifyToken,
  allowRoles,
  requireApprovedSeller,
  requireApprovedDelivery,
  requireAdminPermission,
} from "../middleware/authMiddleware.js";
import { ADMIN_PERMISSIONS } from "../constants/rbac.js";
import {
  riderCodOutlets,
  riderCreateHandover,
  sellerCodSummary,
  sellerConfirmHandover,
  sellerDisputeHandover,
  sellerCreatePayment,
  sellerVerifyPayment,
  adminCodSellers,
  adminCodSellerDetail,
  adminCodDisputes,
  adminCreateCodRequest,
  adminCancelCodRequest,
  adminMarkCodRequestPaid,
  adminResolveCodDispute,
} from "../controller/codCashController.js";

/* COD cash goes rider -> outlet (seller) -> admin share on request. */

/* Mounted at /api/delivery/cod-outlets */
export const codCashRiderRouter = express.Router();
codCashRiderRouter.use(verifyToken, allowRoles("delivery"), requireApprovedDelivery);
codCashRiderRouter.get("/", riderCodOutlets);
codCashRiderRouter.post("/:sellerId/handover", riderCreateHandover);

/* Mounted at /api/seller/cod-cash */
export const codCashSellerRouter = express.Router();
codCashSellerRouter.use(verifyToken, allowRoles("seller"), requireApprovedSeller);
codCashSellerRouter.get("/", sellerCodSummary);
codCashSellerRouter.post("/handovers/:id/confirm", sellerConfirmHandover);
codCashSellerRouter.post("/handovers/:id/dispute", sellerDisputeHandover);
codCashSellerRouter.post("/requests/:id/pay", sellerCreatePayment);
codCashSellerRouter.post("/pay/verify", sellerVerifyPayment);

/* Mounted at /api/admin/cod-cash */
export const codCashAdminRouter = express.Router();
const canView = requireAdminPermission(ADMIN_PERMISSIONS.FINANCE_VIEW, ADMIN_PERMISSIONS.FINANCE_MANAGE);
const canManage = requireAdminPermission(ADMIN_PERMISSIONS.FINANCE_MANAGE);
codCashAdminRouter.use(verifyToken);
codCashAdminRouter.get("/sellers", canView, adminCodSellers);
codCashAdminRouter.get("/sellers/:sellerId", canView, adminCodSellerDetail);
codCashAdminRouter.get("/disputes", canView, adminCodDisputes);
codCashAdminRouter.post("/sellers/:sellerId/requests", canManage, adminCreateCodRequest);
codCashAdminRouter.post("/requests/:id/cancel", canManage, adminCancelCodRequest);
codCashAdminRouter.post("/requests/:id/mark-paid", canManage, adminMarkCodRequestPaid);
codCashAdminRouter.post("/disputes/:id/resolve", canManage, adminResolveCodDispute);
