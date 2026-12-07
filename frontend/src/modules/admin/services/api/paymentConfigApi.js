import axiosInstance from '@core/api/axios';

/** City-wise COD rules (COD on/off, max kg for a COD order). */
export const adminPaymentConfigApi = {
    getCities: () => axiosInstance.get('/admin/payment-config/cities'),
    saveCity: (city, data) => axiosInstance.put(`/admin/payment-config/cities/${encodeURIComponent(city)}`, data),
};
