import React, { useMemo, useEffect, Suspense } from 'react';
import { lazyWithRetry as lazy } from '@core/utils/lazyWithRetry';
import { createBrowserRouter, RouterProvider, Outlet, Navigate, useLocation } from 'react-router-dom';
import ProtectedRoute from '../guards/ProtectedRoute';
import RoleGuard from '../guards/RoleGuard';
import { UserRole } from '../constants/roles';
import RootErrorBoundary from '../../shared/components/RootErrorBoundary';
import { setActiveRole, ROLES } from '../auth/activeRoleStore';

// Providers for Customer Module
import { WishlistProvider } from '../../modules/customer/context/WishlistContext';
import { CartProvider } from '../../modules/customer/context/CartContext';
import CartServiceabilityWatcher from '../../modules/customer/components/shared/CartServiceabilityWatcher';
import { CartAnimationProvider } from '../../modules/customer/context/CartAnimationContext';
import { ProductDetailProvider } from '../../modules/customer/context/ProductDetailContext';
import { LocationProvider } from '../../modules/customer/context/LocationContext';
import ScrollToTop from '../../modules/customer/components/shared/ScrollToTop';
import MetaPixelTracker from '../meta/MetaPixelTracker';

// Public Pages (lazy-loaded)
const Auth = lazy(() => import('../../modules/seller/pages/Auth'));
const ApplicationPending = lazy(() => import('../../modules/seller/pages/ApplicationPending'));
const AdminAuth = lazy(() => import('../../modules/admin/pages/AdminAuth'));
const DeliveryAuth = lazy(() => import('../../modules/delivery/pages/DeliveryAuth'));
const DeliveryApplicationPending = lazy(() => import('../../modules/delivery/pages/DeliveryApplicationPending'));
const CustomerAuth = lazy(() => import('../../modules/customer/pages/CustomerAuth'));
const SellerPrivacyPage = lazy(() => import('../../modules/seller/pages/SellerPrivacyPage'));
const SellerSupportPage = lazy(() => import('../../modules/seller/pages/SellerSupportPage'));
const DeliveryPrivacyPage = lazy(() => import('../../modules/delivery/pages/DeliveryPrivacyPage'));
const DeliverySupportPage = lazy(() => import('../../modules/delivery/pages/DeliverySupportPage'));

// Customer Pages (lazy-loaded)
const Home = lazy(() => import('../../modules/customer/pages/Home'));
const CategoriesPage = lazy(() => import('../../modules/customer/pages/CategoriesPage'));
const CategoryProductsPage = lazy(() => import('../../modules/customer/pages/CategoryProductsPage'));
const WishlistPage = lazy(() => import('../../modules/customer/pages/WishlistPage'));
const OffersPage = lazy(() => import('../../modules/customer/pages/OffersPage'));
const ShopByStorePage = lazy(() => import('../../modules/customer/pages/ShopByStorePage'));
const ProfilePage = lazy(() => import('../../modules/customer/pages/ProfilePage'));
const OrdersPage = lazy(() => import('../../modules/customer/pages/OrdersPage'));
const OrderTransactionsPage = lazy(() => import('../../modules/customer/pages/OrderTransactionsPage'));
const AddressesPage = lazy(() => import('../../modules/customer/pages/AddressesPage'));
const SettingsPage = lazy(() => import('../../modules/customer/pages/SettingsPage'));
const SupportPage = lazy(() => import('../../modules/customer/pages/SupportPage'));
const ChatPage = lazy(() => import('../../modules/customer/pages/ChatPage'));
const TermsPage = lazy(() => import('../../modules/customer/pages/TermsPage'));
const PrivacyPage = lazy(() => import('../../modules/customer/pages/PrivacyPage'));
const AboutPage = lazy(() => import('../../modules/customer/pages/AboutPage'));
const FranchisePage = lazy(() => import('../../modules/customer/pages/FranchisePage'));
const ContactUsPage = lazy(() => import('../../modules/customer/pages/ContactUsPage'));
const WhatWeDeliverPage = lazy(() => import('../../modules/customer/pages/WhatWeDeliverPage'));
const ReturnPolicyPage = lazy(() => import('../../modules/customer/pages/ReturnPolicyPage'));
const ShippingPolicyPage = lazy(() => import('../../modules/customer/pages/ShippingPolicyPage'));
const RefundPolicyPage = lazy(() => import('../../modules/customer/pages/RefundPolicyPage'));
const PolicyPage = lazy(() => import('../../modules/customer/pages/PolicyPage'));
const QualityPolicyPage = lazy(() => import('../../modules/customer/pages/QualityPolicyPage'));
const EditProfilePage = lazy(() => import('../../modules/customer/pages/EditProfilePage'));
const OrderDetailPage = lazy(() => import('../../modules/customer/pages/OrderDetailPage'));
const ProductDetailPage = lazy(() => import('../../modules/customer/pages/ProductDetailPage'));
const CheckoutPage = lazy(() => import('../../modules/customer/pages/CheckoutPage'));
const PaymentStatusPage = lazy(() => import('../../modules/customer/pages/PaymentStatusPage'));
const SearchPage = lazy(() => import('../../modules/customer/pages/SearchPage'));
const WalletPage = lazy(() => import('../../modules/customer/pages/WalletPage'));
const CartPage = lazy(() => import('../../modules/customer/pages/CartPage'));
// [DISABLED - subscriptions] /subscriptions redirects home; to restore, uncomment and point the route back at this page.
// const SubscriptionsPage = lazy(() => import('../../modules/customer/pages/SubscriptionsPage'));
const ReferralsPage = lazy(() => import('../../modules/customer/pages/ReferralsPage'));
const RecipesPage = lazy(() => import('../../modules/customer/pages/RecipesPage'));
const RecipeDetailPage = lazy(() => import('../../modules/customer/pages/RecipeDetailPage'));
const CombosPage = lazy(() => import('../../modules/customer/pages/CombosPage'));
const GalleryPage = lazy(() => import('../../modules/customer/pages/GalleryPage'));
const GalleryDetailPage = lazy(() => import('../../modules/customer/pages/GalleryDetailPage'));

// Lazy load heavy modules
const SellerModule = lazy(() => import('../../modules/seller/routes/index'));
const AdminModule = lazy(() => import('../../modules/admin/routes/index'));
const DeliveryModule = lazy(() => import('../../modules/delivery/routes/index'));

import CustomerLayout from '../../modules/customer/components/layout/CustomerLayout';

const RootLayout = () => {
    const location = useLocation();

    // Synchronously sync the active role with the current URL before rendering guards/routes
    const path = location.pathname;
    let targetRole = ROLES.CUSTOMER;
    if (path.startsWith('/seller')) {
        targetRole = ROLES.SELLER;
    } else if (path.startsWith('/admin')) {
        targetRole = ROLES.ADMIN;
    } else if (path.startsWith('/delivery')) {
        targetRole = ROLES.DELIVERY;
    }

    setActiveRole(targetRole);

    const content = (
        <>
            <ScrollToTop />
            <MetaPixelTracker />
            <Suspense fallback={<div className="flex h-screen items-center justify-center font-outfit">Loading...</div>}>
                <Outlet />
            </Suspense>
        </>
    );

    // The location provider is customer-only: it auto-detects GPS (permission
    // prompt / "couldn't detect your location" toast) and loads the customer
    // profile. Admin, seller and delivery panels must not trigger either.
    return targetRole === ROLES.CUSTOMER
        ? <LocationProvider>{content}</LocationProvider>
        : content;
};

const CustomerLayoutWrapper = () => {
    useEffect(() => {
        setActiveRole(ROLES.CUSTOMER);
    }, []);

    return (
        <WishlistProvider>
            <CartProvider>
                <CartAnimationProvider>
                    <ProductDetailProvider>
                        <CartServiceabilityWatcher />
                        <CustomerLayout>
                            <Suspense fallback={<div className="flex h-screen items-center justify-center font-outfit">Loading...</div>}>
                                <Outlet />
                            </Suspense>
                        </CustomerLayout>
                    </ProductDetailProvider>
                </CartAnimationProvider>
            </CartProvider>
        </WishlistProvider>
    );
};

const AppRouter = () => {
    const router = useMemo(() => createBrowserRouter([
        {
            path: '/',
            element: <RootLayout />,
            errorElement: <RootErrorBoundary />,
            children: [
                {
                    path: 'login',
                    element: <CustomerAuth />,
                },
                {
                    path: 'signup',
                    element: <CustomerAuth />,
                },
                {
                    path: 'seller/auth',
                    element: <Auth />,
                },
                {
                    path: 'seller/pending-approval',
                    element: <ApplicationPending />,
                },
                {
                    path: 'seller/privacy',
                    element: <SellerPrivacyPage />,
                },
                {
                    path: 'seller/support',
                    element: <SellerSupportPage />,
                },
                {
                    path: 'admin/auth',
                    element: <AdminAuth />,
                },
                {
                    path: 'delivery/auth',
                    element: <DeliveryAuth />,
                },
                {
                    path: 'delivery/pending-approval',
                    element: <DeliveryApplicationPending />,
                },
                {
                    path: 'delivery/privacy',
                    element: <DeliveryPrivacyPage />,
                },
                {
                    path: 'delivery/support',
                    element: <DeliverySupportPage />,
                },
                {
                    path: 'seller/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.SELLER]}>
                                <SellerModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'admin/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.ADMIN]}>
                                <AdminModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'delivery/*',
                    element: (
                        <ProtectedRoute>
                            <RoleGuard allowedRoles={[UserRole.DELIVERY]}>
                                <DeliveryModule />
                            </RoleGuard>
                        </ProtectedRoute>
                    ),
                },
                {
                    path: 'unauthorized',
                    element: <div className="flex h-screen items-center justify-center font-outfit">Unauthorized Access</div>,
                },
                {
                    element: <CustomerLayoutWrapper />,
                    children: [
                        { index: true, element: <Home /> },
                        { path: 'categories', element: <CategoriesPage /> },
                        { path: 'category/:categoryName', element: <CategoryProductsPage /> },
                        { path: 'product/:id', element: <ProductDetailPage /> },
                        { path: 'products/:id', element: <ProductDetailPage /> },
                        { path: 'terms', element: <TermsPage /> },
                        { path: 'privacy', element: <PrivacyPage /> },
                        { path: 'about', element: <AboutPage /> },
                        { path: 'franchise', element: <FranchisePage /> },
                        { path: 'contact', element: <ContactUsPage /> },
                        { path: 'contact-us', element: <ContactUsPage /> },
                        { path: 'what-we-deliver', element: <WhatWeDeliverPage /> },
                        { path: 'products', element: <WhatWeDeliverPage /> },
                        { path: 'return-policy', element: <ReturnPolicyPage /> },
                        { path: 'shipping-policy', element: <ShippingPolicyPage /> },
                        { path: 'delivery-policy', element: <ShippingPolicyPage /> },
                        { path: 'refund-policy', element: <RefundPolicyPage /> },
                        { path: 'refund-replacement-policy', element: <RefundPolicyPage /> },
                        { path: 'policy', element: <PolicyPage /> },
                        { path: 'policies', element: <PolicyPage /> },
                        { path: 'quality-policy', element: <QualityPolicyPage /> },
                        { path: 'offers', element: <OffersPage /> },
                        { path: 'shop-by-store', element: <ShopByStorePage /> },
                        { path: 'gallery', element: <GalleryPage /> },
                        { path: 'gallery/:slug', element: <GalleryDetailPage /> },
                        { path: 'wishlist', element: <ProtectedRoute><WishlistPage /></ProtectedRoute> },
                        { path: 'orders', element: <ProtectedRoute><OrdersPage /></ProtectedRoute> },
                        { path: 'orders/:orderId', element: <ProtectedRoute><OrderDetailPage /></ProtectedRoute> },
                        { path: 'transactions', element: <ProtectedRoute><OrderTransactionsPage /></ProtectedRoute> },
                        { path: 'addresses', element: <ProtectedRoute><AddressesPage /></ProtectedRoute> },
                        { path: 'settings', element: <ProtectedRoute><SettingsPage /></ProtectedRoute> },
                        { path: 'support', element: <SupportPage /> },
                        { path: 'chat', element: <ProtectedRoute><ChatPage /></ProtectedRoute> },
                        { path: 'cart', element: <CartPage /> },
                        { path: 'checkout', element: <ProtectedRoute><CheckoutPage /></ProtectedRoute> },
                        { path: 'payment-status', element: <PaymentStatusPage /> },
                        { path: 'profile', element: <ProtectedRoute><ProfilePage /></ProtectedRoute> },
                        { path: 'profile/edit', element: <ProtectedRoute><EditProfilePage /></ProtectedRoute> },
                        { path: 'wallet', element: <ProtectedRoute><WalletPage /></ProtectedRoute> },
                        { path: 'subscriptions', element: <Navigate to="/" replace /> },
                        { path: 'referrals', element: <ProtectedRoute><ReferralsPage /></ProtectedRoute> },
                        { path: 'recipes', element: <Navigate to="/" replace /> },
                        { path: 'recipes/:id', element: <Navigate to="/" replace /> },
                        { path: 'combos', element: <Navigate to="/" replace /> },
                        { path: 'search', element: <SearchPage /> },
                    ]
                },
                {
                    path: '*',
                    element: <Navigate to="/" replace />
                }
            ]
        }
    ]), []);

    return <RouterProvider router={router} />;
};

export default AppRouter;
