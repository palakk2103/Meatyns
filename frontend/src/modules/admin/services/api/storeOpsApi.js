import axiosInstance from '@core/api/axios';

/**
 * Per-store operations: each store's products (switches, stock mode, stock,
 * own price), city-wise prices and the app sales report.
 */
export const adminStoreOpsApi = {
    getSellerStoreProducts: (sellerId) => axiosInstance.get(`/products/admin/seller/${sellerId}`),
    setProductAvailability: (productId, data) =>
        axiosInstance.patch(`/products/${productId}/availability`, data),
    setProductInventory: (productId, data) =>
        axiosInstance.patch(`/products/${productId}/inventory`, data),
    resetProductToCityPrice: (productId) =>
        axiosInstance.post(`/products/${productId}/reset-city-price`),

    getCityPricing: () => axiosInstance.get('/admin/city-pricing'),
    saveCityPrice: (data) => axiosInstance.put('/admin/city-pricing', data),

    getSalesReport: (params) => axiosInstance.get('/admin/sales-report', { params }),
    getSalesReportSellers: () => axiosInstance.get('/admin/sales-report/sellers'),
};
