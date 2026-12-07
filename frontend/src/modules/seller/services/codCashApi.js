import axiosInstance from "@core/api/axios";

/** Seller: COD cash received from delivery partners and the admin's share. */
export const sellerCodCashApi = {
  getSummary: () => axiosInstance.get("/seller/cod-cash"),
  confirmHandover: (id) => axiosInstance.post(`/seller/cod-cash/handovers/${id}/confirm`),
  disputeHandover: (id, reason) => axiosInstance.post(`/seller/cod-cash/handovers/${id}/dispute`, { reason }),
  startPayment: (requestId) => axiosInstance.post(`/seller/cod-cash/requests/${requestId}/pay`),
  verifyPayment: (data) => axiosInstance.post("/seller/cod-cash/pay/verify", data),
};

export default sellerCodCashApi;
