import axiosInstance from "@core/api/axios";

/** Admin: COD cash held by outlets and the admin share they owe. */
export const adminCodCashApi = {
  getSellers: () => axiosInstance.get("/admin/cod-cash/sellers"),
  getSeller: (sellerId) => axiosInstance.get(`/admin/cod-cash/sellers/${sellerId}`),
  getDisputes: () => axiosInstance.get("/admin/cod-cash/disputes"),
  requestPayment: (sellerId, data) => axiosInstance.post(`/admin/cod-cash/sellers/${sellerId}/requests`, data),
  cancelRequest: (id) => axiosInstance.post(`/admin/cod-cash/requests/${id}/cancel`),
  markPaid: (id) => axiosInstance.post(`/admin/cod-cash/requests/${id}/mark-paid`),
  resolveDispute: (id, data) => axiosInstance.post(`/admin/cod-cash/disputes/${id}/resolve`, data),
};

export default adminCodCashApi;
