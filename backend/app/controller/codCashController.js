import handleResponse from "../utils/helper.js";
import {
  getRiderCodByOutlet,
  createHandover,
  confirmHandover,
  disputeHandover,
  getSellerCodSummary,
  createSellerCodPaymentOrder,
  verifySellerCodPayment,
  getAdminSellerCodOverview,
  getAdminSellerCodDetail,
  listCodDisputes,
  createSellerCodRequest,
  cancelSellerCodRequest,
  markSellerCodRequestPaidOffline,
  resolveCodDispute,
} from "../services/finance/sellerCodService.js";

const me = (req) => req.user?.id ?? req.user?._id;

const wrap = (message, fn, status = 200) => async (req, res) => {
  try {
    const result = await fn(req);
    return handleResponse(res, status, message, result);
  } catch (error) {
    // Razorpay SDK errors carry Razorpay's own status (e.g. 429): report
    // them as a gateway problem, not as the user's request being wrong.
    if (error?.error && !(error instanceof Error)) {
      return handleResponse(res, 502, "Payment gateway is busy. Please try again in a minute.");
    }
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* Rider */
export const riderCodOutlets = wrap("COD cash by outlet", (req) => getRiderCodByOutlet(me(req)));
export const riderCreateHandover = wrap(
  "Handover sent to outlet for confirmation",
  (req) => createHandover({ deliveryBoyId: me(req), sellerId: req.params.sellerId }),
  201,
);

/* Seller */
export const sellerCodSummary = wrap("COD cash summary", (req) => getSellerCodSummary(me(req)));
export const sellerConfirmHandover = wrap("Cash receipt confirmed", (req) =>
  confirmHandover({ sellerId: me(req), handoverId: req.params.id }),
);
export const sellerDisputeHandover = wrap("Reported to admin", (req) =>
  disputeHandover({ sellerId: me(req), handoverId: req.params.id, reason: req.body?.reason }),
);
export const sellerCreatePayment = wrap("Payment started", (req) =>
  createSellerCodPaymentOrder({ sellerId: me(req), requestId: req.params.id }),
);
export const sellerVerifyPayment = wrap("Payment received", (req) =>
  verifySellerCodPayment({ sellerId: me(req), ...(req.body || {}) }),
);

/* Admin */
export const adminCodSellers = wrap("Seller COD overview", () => getAdminSellerCodOverview());
export const adminCodSellerDetail = wrap("Seller COD detail", (req) =>
  getAdminSellerCodDetail(req.params.sellerId),
);
export const adminCodDisputes = wrap("COD disputes", () => listCodDisputes());
export const adminCreateCodRequest = wrap(
  "Payment requested from outlet",
  (req) =>
    createSellerCodRequest({
      adminId: me(req),
      sellerId: req.params.sellerId,
      amount: req.body?.amount,
      note: req.body?.note,
    }),
  201,
);
export const adminCancelCodRequest = wrap("Request cancelled", (req) =>
  cancelSellerCodRequest({ requestId: req.params.id }),
);
export const adminMarkCodRequestPaid = wrap("Marked as paid", (req) =>
  markSellerCodRequestPaidOffline({ adminId: me(req), requestId: req.params.id }),
);
export const adminResolveCodDispute = wrap("Dispute resolved", (req) =>
  resolveCodDispute({
    adminId: me(req),
    handoverId: req.params.id,
    decision: req.body?.decision,
    note: req.body?.note,
  }),
);
