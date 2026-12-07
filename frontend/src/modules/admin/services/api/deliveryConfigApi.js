import axiosInstance from '@core/api/axios';

/** City-wise delivery method (own team vs third-party) and third-party order actions. */
export const adminDeliveryConfigApi = {
    getCities: () => axiosInstance.get('/admin/delivery-config/cities'),
    saveCity: (city, data) => axiosInstance.put(`/admin/delivery-config/cities/${encodeURIComponent(city)}`, data),
    testProvider: (provider) => axiosInstance.post(`/admin/delivery-config/providers/${provider}/test`),
    retryOrder: (orderId) => axiosInstance.post(`/admin/delivery-config/orders/${encodeURIComponent(orderId)}/retry`),
    refreshOrder: (orderId) => axiosInstance.post(`/admin/delivery-config/orders/${encodeURIComponent(orderId)}/refresh`),
};
