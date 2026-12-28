
import axiosInstance from '@core/api/axios';

export const sellerApi = {
    login: (data) => axiosInstance.post('/seller/login', data, { withCredentials: true }),
    sendLoginOtp: (data) => axiosInstance.post('/seller/login-otp', data),
    verifyLoginOtp: (data) => axiosInstance.post('/seller/verify-login-otp', data, { withCredentials: true }),
    signup: (data) => axiosInstance.post('/seller/signup', data),
    sendVerificationOtp: (data) => axiosInstance.post('/seller/verification/send-otp', data),
    verifyVerificationOtp: (data) => axiosInstance.post('/seller/verification/verify-otp', data),
    // Products
    getProducts: (params) => axiosInstance.get('/products/seller/me', { params }),
    getProductById: (id) => axiosInstance.get(`/products/${id}`),
    createProduct: (data) => axiosInstance.post('/products', data),
    bulkCreateProducts: (data) => axiosInstance.post('/products/bulk', data),
    updateProduct: (id, data) => axiosInstance.put(`/products/${id}`, data),
    deleteProduct: (id) => axiosInstance.delete(`/products/${id}`),

    // Categories (Public)
    getCategories: () => axiosInstance.get('/admin/categories'),
    getCategoryTree: () => axiosInstance.get('/admin/categories?tree=true'),

    // Others
    getStats: (range) => axiosInstance.get('/seller/stats', { params: { range } }),
    getOrders: (params) => axiosInstance.get('/orders/seller-orders', { params }),
    getDueScheduledOrders: () => axiosInstance.get('/orders/seller-scheduled-due'),
    updateOrderStatus: (orderId, data) => axiosInstance.put(`/orders/status/${orderId}`, data),
    getEarnings: () => axiosInstance.get('/seller/earnings'),
    getWalletSummary: () => axiosInstance.get('/seller/wallet/summary'),
    getProfile: () => axiosInstance.get('/seller/profile'),
    // City delivery method (own team vs third-party) — own city only
    getDeliveryMethod: () => axiosInstance.get('/seller/delivery-config'),
    saveDeliveryMethod: (data) => axiosInstance.put('/seller/delivery-config', data),
    retryThirdPartyOrder: (orderId) => axiosInstance.post(`/seller/delivery-config/orders/${encodeURIComponent(orderId)}/retry`),
    refreshThirdPartyOrder: (orderId) => axiosInstance.post(`/seller/delivery-config/orders/${encodeURIComponent(orderId)}/refresh`),
    // City COD rules (COD on/off, max kg per COD order) — own city only
    getCodRules: () => axiosInstance.get('/seller/payment-config'),
    saveCodRules: (data) => axiosInstance.put('/seller/payment-config', data),
    updateProfile: (data) => axiosInstance.put('/seller/profile', data),
    updateDocuments: (data) => axiosInstance.put('/seller/profile/documents', data),
    viewDocument: (docKey) => axiosInstance.get(`/seller/profile/documents/${encodeURIComponent(docKey)}/view`, { responseType: 'blob' }),
    deleteAccount: () => axiosInstance.delete('/seller/profile'),
    toggleStoreStatus: (data) => axiosInstance.patch('/seller/store-status', data),
    updateStoreHours: (data) => axiosInstance.put('/seller/store-hours', data),
    updateHolidays: (holidays) => axiosInstance.put('/seller/holidays', { holidays }),

    // Product ON/OFF switches (sellers do not see or change stock)
    getAvailabilityList: () => axiosInstance.get('/products/seller/availability'),
    setAvailability: (productId, data) => axiosInstance.patch(`/products/${productId}/availability`, data),

    // App (online) sales report: ?date=YYYY-MM-DD or ?from&to
    getSalesReport: (params) => axiosInstance.get('/seller/sales-report', { params }),

    // Stock
    adjustStock: (data) => axiosInstance.post('/products/adjust-stock', data),
    getStockHistory: () => axiosInstance.get('/products/stock-history'),

    // Daily carcass log
    getDailyStock: (params) => axiosInstance.get('/seller/daily-stock', { params }),
    getDailyStockProducts: () => axiosInstance.get('/seller/daily-stock/products'),
    saveDailyStock: (data) => axiosInstance.put('/seller/daily-stock', data),

    // Notifications
    getNotifications: () => axiosInstance.get('/notifications'),
    markNotificationRead: (id) => axiosInstance.put(`/notifications/${id}/read`),
    markAllNotificationsRead: () => axiosInstance.put('/notifications/mark-all-read'),
    deleteNotification: (id) => axiosInstance.delete(`/notifications/${id}`),
    clearAllNotifications: () => axiosInstance.delete('/notifications?clearAll=true'),

    // Money Requests
    requestWithdrawal: (data) => axiosInstance.post('/seller/request-withdrawal', data),
    getBankDetails: () => axiosInstance.get('/seller/bank-details'),
    updateBankDetails: (data) => axiosInstance.put('/seller/bank-details', data),

    // Returns
    getReturns: (params) => axiosInstance.get('/orders/seller-returns', { params }),
    getReturnDetails: (orderId) => axiosInstance.get(`/orders/${orderId}/returns`),
    approveReturn: (orderId, data) => axiosInstance.put(`/orders/returns/${orderId}/approve`, data),
    rejectReturn: (orderId, data) => axiosInstance.put(`/orders/returns/${orderId}/reject`, data),
    assignReturnDelivery: (orderId, data) => axiosInstance.put(`/orders/returns/${orderId}/assign-delivery`, data),

    // Partial Fulfillment & Item Refunds (ORD-005)
    getOrderItemRefundPreview: (orderId, itemIndex) =>
        axiosInstance.get(`/orders/${orderId}/items/${itemIndex}/refund-preview`),
    markOrderItemUnavailable: (orderId, itemIndex, data) =>
        axiosInstance.post(`/orders/${orderId}/items/${itemIndex}/unavailable`, data),
    retryOrderItemRefund: (orderId, itemIndex) =>
        axiosInstance.post(`/orders/${orderId}/items/${itemIndex}/retry-refund`),
};
