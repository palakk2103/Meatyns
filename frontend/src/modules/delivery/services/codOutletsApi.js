import axiosInstance from "@core/api/axios";

/** Rider: COD cash to hand to each outlet. */
export const codOutletsApi = {
  getOutlets: () => axiosInstance.get("/delivery/cod-outlets"),
  handover: (sellerId) => axiosInstance.post(`/delivery/cod-outlets/${sellerId}/handover`),
};

export default codOutletsApi;
