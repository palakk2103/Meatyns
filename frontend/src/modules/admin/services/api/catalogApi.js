import axiosInstance from '@core/api/axios';

/**
 * Admin catalog endpoints: categories and products (moderation included).
 * Per-domain split (P4.5).
 */
export const adminCatalogApi = {
    // Category Management
    getCategories: (params) => axiosInstance.get('/admin/categories', { params }),
    getCategoryTree: () => axiosInstance.get('/admin/categories?tree=true'),
    createCategory: (formData) =>
        axiosInstance.post('/admin/categories', formData),
    updateCategory: (id, formData) =>
        axiosInstance.put(`/admin/categories/${id}`, formData),
    deleteCategory: (id) => axiosInstance.delete(`/admin/categories/${id}`),
    deleteAllCategories: (params) =>
        axiosInstance.delete('/admin/categories/all', { params }),
    deleteBulkCategories: (data) =>
        axiosInstance.delete('/admin/categories/bulk', { data }),
    getParentUnits: () => axiosInstance.get('/admin/categories?flat=true'),
    // Store cities for the "sold only in these cities" picker
    getStoreCities: () => axiosInstance.get('/admin/categories/store-cities'),

    // Daily carcass report
    getDailyStock: (params) => axiosInstance.get('/admin/daily-stock', { params }),
    getDailyStockSellers: () => axiosInstance.get('/admin/daily-stock/sellers'),
    getDailyStockProducts: (sellerId) => axiosInstance.get('/admin/daily-stock/products', { params: { sellerId } }),
    saveDailyStock: (data) => axiosInstance.put('/admin/daily-stock', data),

    // Product Management
    getProducts: (params) => axiosInstance.get('/products', { params }),
    getProductModerationList: (params) =>
        axiosInstance.get('/products/moderation', { params }),
    approveProductModeration: (id, data = {}) =>
        axiosInstance.patch(`/products/moderation/${id}/approve`, data),
    rejectProductModeration: (id, data = {}) =>
        axiosInstance.patch(`/products/moderation/${id}/reject`, data),
    createProduct: (formData) => axiosInstance.post('/products', formData),
    updateProduct: (id, formData) =>
        axiosInstance.put(`/products/${id}`, formData),
    deleteProduct: (id) => axiosInstance.delete(`/products/${id}`),

    // Store-Wise Inventory & Stock Audit
    getInventory: (params) => axiosInstance.get('/admin/inventory', { params }),
    adjustStock: (data) => axiosInstance.post('/admin/inventory/adjust', data),
    getStockHistory: (params) => axiosInstance.get('/admin/inventory/history', { params }),
};

export default adminCatalogApi;
