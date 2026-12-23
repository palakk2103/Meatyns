import React, { useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { lazyWithRetry } from "@core/utils/lazyWithRetry";
import DashboardLayout from "@shared/layout/DashboardLayout";
import { useSupportUnread } from "@core/context/SupportUnreadContext";
import { setActiveRole, ROLES } from "@core/auth/activeRoleStore";
import {
  LayoutDashboard,
  Tag,
  Box,
  Building2,
  Truck,
  Wallet,
  Banknote,
  Receipt,
  CircleDollarSign,
  Users,
  HelpCircle,
  ClipboardList,
  RotateCcw,
  Settings,
  Terminal,
  Sparkles,
  User,
  ShieldCheck,
  Megaphone,
  Calendar,
  Gift,
  Images,
  BarChart3,
} from "lucide-react";
import { useAuth } from "@core/context/AuthContext";

const Dashboard = lazyWithRetry(() => import("../pages/Dashboard"));
const CategoryManagement = lazyWithRetry(
  () => import("../pages/CategoryManagement"),
);
const HeaderCategories = lazyWithRetry(
  () => import("../pages/categories/HeaderCategories"),
);
const Level2Categories = lazyWithRetry(
  () => import("../pages/categories/Level2Categories"),
);
const SubCategories = lazyWithRetry(
  () => import("../pages/categories/SubCategories"),
);
const CategoryHierarchy = lazyWithRetry(
  () => import("../pages/categories/CategoryHierarchy"),
);
const ProductManagement = lazyWithRetry(
  () => import("../pages/ProductManagement"),
);
const ActiveSellers = lazyWithRetry(() => import("../pages/ActiveSellers"));
const PendingSellers = lazyWithRetry(() => import("../pages/PendingSellers"));
const SellerLocations = lazyWithRetry(() => import("../pages/SellerLocations"));
const ActiveDeliveryBoys = lazyWithRetry(
  () => import("../pages/ActiveDeliveryBoys"),
);
const PendingDeliveryBoys = lazyWithRetry(
  () => import("../pages/PendingDeliveryBoys"),
);
const DeliveryFunds = lazyWithRetry(() => import("../pages/DeliveryFunds"));
const AdminWallet = lazyWithRetry(() => import("../pages/AdminWallet"));
const WithdrawalRequests = lazyWithRetry(
  () => import("../pages/WithdrawalRequests"),
);
const SellerTransactions = lazyWithRetry(
  () => import("../pages/SellerTransactions"),
);
const CashCollection = lazyWithRetry(() => import("../pages/CashCollection"));
const SellerCodCash = lazyWithRetry(() => import("../pages/SellerCodCash"));
const CustomerManagement = lazyWithRetry(
  () => import("../pages/CustomerManagement"),
);
const CustomerDetail = lazyWithRetry(() => import("../pages/CustomerDetail"));
const UserManagement = lazyWithRetry(() => import("../pages/UserManagement"));
const Profile = lazyWithRetry(() => import("@/pages/Profile"));
const FAQManagement = lazyWithRetry(() => import("../pages/FAQManagement"));
const OrdersList = lazyWithRetry(() => import("../pages/OrdersList"));
const OrderDetail = lazyWithRetry(() => import("../pages/OrderDetail"));
const Returns = lazyWithRetry(() => import("../pages/Returns"));
const SellerDetail = lazyWithRetry(() => import("../pages/SellerDetail"));
const SupportTickets = lazyWithRetry(() => import("../pages/SupportTickets"));
const ReviewModeration = lazyWithRetry(() => import("../pages/ReviewModeration"));
const FleetTracking = lazyWithRetry(() => import("../pages/FleetTracking"));
const CouponManagement = lazyWithRetry(() => import("../pages/CouponManagement"));
const ContentManager = lazyWithRetry(() => import("../pages/ContentManager"));
const HeroCategoriesPerPage = lazyWithRetry(() => import("../pages/HeroCategoriesPerPage"));
const NotificationComposer = lazyWithRetry(
  () => import("../pages/NotificationComposer"),
);
const OffersManagement = lazyWithRetry(
  () => import("../pages/OffersManagement"),
);
const FlashDealsManagement = lazyWithRetry(
  () => import("../pages/FlashDealsManagement"),
);
const OfferSectionsManagement = lazyWithRetry(
  () => import("../pages/OfferSectionsManagement"),
);
const ShopByStoreManagement = lazyWithRetry(
  () => import("../pages/ShopByStoreManagement"),
);
const AdminSettings = lazyWithRetry(() => import("../pages/AdminSettings"));
const EnvSettings = lazyWithRetry(() => import("../pages/EnvSettings"));
const AdminProfile = lazyWithRetry(() => import("../pages/AdminProfile"));
const MetaAdsManager = lazyWithRetry(() => import("../pages/metaAds/MetaAdsManager"));
// [DISABLED - subscriptions] To restore: uncomment this and the /subscriptions route below.
// const SubscriptionsManagement = lazyWithRetry(() => import("../pages/SubscriptionsManagement"));
const ReferralsManagement = lazyWithRetry(() => import("../pages/ReferralsManagement"));
const RecipesManagement = lazyWithRetry(() => import("../pages/RecipesManagement"));
const CombosManagement = lazyWithRetry(() => import("../pages/CombosManagement"));
const DeliveryManagement = lazyWithRetry(() => import("../pages/DeliveryManagement"));
const GalleryManagement = lazyWithRetry(() => import("../pages/GalleryManagement"));
const DailyCarcassReport = lazyWithRetry(() => import("../pages/DailyCarcassReport"));
const StoreProducts = lazyWithRetry(() => import("../pages/StoreProducts"));
const CityPricing = lazyWithRetry(() => import("../pages/CityPricing"));
const CityDeliveryMethod = lazyWithRetry(() => import("../pages/CityDeliveryMethod"));
const CityCodRules = lazyWithRetry(() => import("../pages/CityCodRules"));
const StoreStatus = lazyWithRetry(() => import("../pages/StoreStatus"));
const SalesReport = lazyWithRetry(() => import("../pages/SalesReport"));

const navItems = [
  {
    label: "Dashboard",
    path: "/admin",
    icon: LayoutDashboard,
    color: "indigo",
    end: true,
  },
  {
    label: "Categories",
    icon: Tag,
    color: "rose",
    roles: ["super_admin", "admin", "inventory_manager"],
    children: [
      { label: "Category Management", path: "/admin/categories" },
      { label: "Category Hierarchy", path: "/admin/categories/hierarchy" },
      { label: "Header Categories", path: "/admin/categories/header" },
      { label: "Main Categories", path: "/admin/categories/level2" },
      { label: "Sub-Categories", path: "/admin/categories/sub" },
    ],
  },
  {
    label: "Products",
    icon: Box,
    color: "amber",
    roles: ["super_admin", "admin", "inventory_manager"],
    children: [
      // end: true so "All Products" is not highlighted on /admin/products/new
      { label: "All Products", path: "/admin/products", end: true },
      { label: "Add Product", path: "/admin/products/new" },
      { label: "Store Products (stock & ON/OFF)", path: "/admin/store-products" },
      { label: "City Pricing", path: "/admin/city-pricing" },
    ],
  },
  { label: "Sales Report", path: "/admin/sales-report", icon: BarChart3, color: "emerald", roles: ["super_admin", "admin", "inventory_manager", "order_manager"] },
  { label: "Daily Carcass Report", path: "/admin/daily-carcass", icon: ClipboardList, color: "rose", roles: ["super_admin", "admin", "inventory_manager"] },
  {
    label: "Marketing Tools",
    icon: Sparkles,
    color: "amber",
    roles: ["super_admin", "admin", "marketing_manager"],
    children: [
      { label: "Flash Deals", path: "/admin/flash-deals" },
      { label: "Create Sections", path: "/admin/experience-studio" },
      { label: "Hero & categories per page", path: "/admin/hero-categories" },
      { label: "Send Notifications", path: "/admin/notifications" },
      { label: "Coupons & Promos", path: "/admin/coupons" },
      { label: "Offer Sections", path: "/admin/offer-sections" },
      { label: "Shop by Store", path: "/admin/shop-by-store" },
    ],
  },
  {
    label: "Retention & Growth",
    icon: Calendar,
    color: "amber",
    roles: ["super_admin", "admin", "marketing_manager"],
    children: [
      { label: "Referrals & Invites", path: "/admin/referrals" },
    ],
  },
  {
    label: "Content Management",
    icon: Images,
    color: "rose",
    roles: ["super_admin", "admin", "marketing_manager"],
    children: [{ label: "Gallery", path: "/admin/gallery" }],
  },
  {
    label: "Marketing & Meta Ads",
    icon: Megaphone,
    color: "blue",
    roles: ["super_admin", "admin", "marketing_manager"],
    children: [
      { label: "Overview", path: "/admin/meta-ads" },
      { label: "Meta Account Connection", path: "/admin/meta-ads/connect" },
      { label: "Campaigns", path: "/admin/meta-ads/campaigns" },
      { label: "Performance Analytics", path: "/admin/meta-ads/analytics" },
      { label: "Pixel and Conversion Tracking", path: "/admin/meta-ads/tracking" },
      { label: "Integration Settings", path: "/admin/meta-ads/settings" },
    ],
  },
  {
    label: "Customer Support",
    icon: Receipt,
    color: "emerald",
    roles: ["super_admin", "admin", "order_manager"],
    children: [
      { label: "Help Tickets", path: "/admin/support-tickets" },
      { label: "Review Content", path: "/admin/moderation" },
    ],
  },
  {
    label: "Sellers",
    icon: Building2,
    color: "blue",
    roles: ["super_admin", "admin", "inventory_manager"],
    children: [
      { label: "Active Sellers", path: "/admin/sellers/active" },
      { label: "Waiting for Review", path: "/admin/sellers/pending" },
      { label: "Seller Locations", path: "/admin/seller-locations" },
      { label: "Store Timing & Holidays", path: "/admin/store-status" },
    ],
  },
  {
    label: "Delivery Management",
    icon: Truck,
    color: "emerald",
    roles: ["super_admin", "admin", "delivery_manager"],
    children: [
      { label: "Delivery Slots & Charges", path: "/admin/delivery-management" },
      { label: "City Delivery Method", path: "/admin/delivery-method" },
      { label: "City COD Rules", path: "/admin/cod-rules" },
      { label: "Active Drivers", path: "/admin/delivery-boys/active" },
      { label: "Waiting for Review", path: "/admin/delivery-boys/pending" },
      { label: "Track Drivers", path: "/admin/tracking" },
      { label: "Send Money", path: "/admin/delivery-funds" },
    ],
  },
  { label: "Wallet", path: "/admin/wallet", icon: Wallet, color: "violet", roles: ["super_admin", "admin"] },
  {
    label: "Money Requests",
    path: "/admin/withdrawals",
    icon: Banknote,
    color: "cyan",
    roles: ["super_admin", "admin"],
  },
  {
    label: "Seller Payments",
    path: "/admin/seller-transactions",
    icon: Receipt,
    color: "orange",
    roles: ["super_admin", "admin"],
  },
  {
    label: "Outlet COD Cash",
    path: "/admin/outlet-cod-cash",
    icon: CircleDollarSign,
    color: "orange",
    roles: ["super_admin", "admin"],
  },
  {
    label: "Collect Cash",
    path: "/admin/cash-collection",
    icon: CircleDollarSign,
    color: "green",
    roles: ["super_admin", "admin", "delivery_manager"],
  },
  { label: "Customers", path: "/admin/customers", icon: Users, color: "sky", roles: ["super_admin", "admin", "order_manager"] },
  { label: "FAQs", path: "/admin/faqs", icon: HelpCircle, color: "pink", roles: ["super_admin", "admin", "marketing_manager"] },
  {
    label: "Orders",
    icon: ClipboardList,
    color: "fuchsia",
    roles: ["super_admin", "admin", "order_manager"],
    children: [
      { label: "All Orders", path: "/admin/orders/all" },
      { label: "New Orders", path: "/admin/orders/pending" },
      { label: "Being Prepared", path: "/admin/orders/processed" },
      { label: "On the Way", path: "/admin/orders/out-for-delivery" },
      { label: "Delivered", path: "/admin/orders/delivered" },
      { label: "Cancelled", path: "/admin/orders/cancelled" },
      { label: "Returned", path: "/admin/orders/returned" },
      { label: "Return Requests", path: "/admin/returns" },
    ],
  },
  {
    label: "Fees & Charges",
    path: "/admin/billing",
    icon: RotateCcw,
    color: "red",
    roles: ["super_admin", "admin"],
  },
  {
    label: "Settings",
    path: "/admin/settings",
    icon: Settings,
    color: "slate",
    roles: ["super_admin", "admin"],
  },
  {
    label: "Platform Staff",
    path: "/admin/users",
    icon: ShieldCheck,
    color: "indigo",
    roles: ["super_admin", "admin"],
  },
  { label: "My Profile", path: "/admin/profile", icon: User, color: "indigo" },
  { label: "System Settings", path: "/admin/env", icon: Terminal, color: "dark", roles: ["super_admin", "admin"] },
];

const BillingCharges = lazyWithRetry(() => import("../pages/BillingCharges"));

const AdminRoutes = () => {
  useEffect(() => {
    setActiveRole(ROLES.ADMIN);
  }, []);

  const { user } = useAuth();
  const currentRole = String(user?.adminRole || user?.role || "super_admin").toLowerCase();
  const isSuper = currentRole === "super_admin" || currentRole === "admin";

  const { totalUnread } = useSupportUnread();

  const visibleNavItems = React.useMemo(() => {
    return navItems.filter((item) => {
      if (!item.roles) return true;
      if (isSuper) return true;
      return item.roles.includes(currentRole);
    });
  }, [currentRole, isSuper]);

  const navItemsWithBadges = React.useMemo(() => {
    const count = Number.isFinite(totalUnread) ? totalUnread : 0;
    if (count <= 0) return visibleNavItems;
    return visibleNavItems.map((item) => {
      if (item?.label !== "Customer Support") return item;
      return { ...item, badgeCount: count };
    });
  }, [visibleNavItems, totalUnread]);

  return (
    <DashboardLayout navItems={navItemsWithBadges} title="Admin Center">
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/users" element={<UserManagement />} />
        <Route path="/profile" element={<AdminProfile />} />
        {/* Category management routes */}
        <Route path="/categories" element={<CategoryManagement />} />
        <Route path="/categories/header" element={<HeaderCategories />} />
        <Route path="/categories/level2" element={<Level2Categories />} />
        <Route path="/categories/sub" element={<SubCategories />} />
        <Route path="/categories/hierarchy" element={<CategoryHierarchy />} />
        <Route path="/products" element={<ProductManagement />} />
        {/* Sidebar "Add Product": same page with the Add Product form open */}
        <Route path="/products/new" element={<ProductManagement startWithAdd />} />
        <Route path="/daily-carcass" element={<DailyCarcassReport />} />
        <Route path="/store-products" element={<StoreProducts />} />
        <Route path="/city-pricing" element={<CityPricing />} />
        <Route path="/delivery-method" element={<CityDeliveryMethod />} />
        <Route path="/cod-rules" element={<CityCodRules />} />
        <Route path="/store-status" element={<StoreStatus />} />
        <Route path="/sales-report" element={<SalesReport />} />
        <Route path="/sellers/active" element={<ActiveSellers />} />
        <Route path="/sellers/active/:id" element={<SellerDetail />} />
        <Route path="/support-tickets" element={<SupportTickets />} />
        <Route path="/moderation" element={<ReviewModeration />} />
        <Route path="/experience-studio" element={<ContentManager />} />
        <Route path="/hero-categories" element={<HeroCategoriesPerPage />} />
        <Route path="/notifications" element={<NotificationComposer />} />
        <Route path="/flash-deals" element={<FlashDealsManagement />} />
        <Route path="/offers" element={<OffersManagement />} />
        <Route path="/offer-sections" element={<OfferSectionsManagement />} />
        <Route path="/shop-by-store" element={<ShopByStoreManagement />} />
        <Route path="/coupons" element={<CouponManagement />} />
        <Route path="/sellers/pending" element={<PendingSellers />} />
        <Route path="/seller-locations" element={<SellerLocations />} />
        <Route path="/delivery-boys/active" element={<ActiveDeliveryBoys />} />
        <Route
          path="/delivery-boys/pending"
          element={<PendingDeliveryBoys />}
        />
        <Route path="/tracking" element={<FleetTracking />} />
        <Route path="/delivery-funds" element={<DeliveryFunds />} />
        <Route path="/wallet" element={<AdminWallet />} />
        <Route path="/withdrawals" element={<WithdrawalRequests />} />
        <Route path="/seller-transactions" element={<SellerTransactions />} />
        <Route path="/cash-collection" element={<CashCollection />} />
        <Route path="/outlet-cod-cash" element={<SellerCodCash />} />
        <Route path="/customers" element={<CustomerManagement />} />
        <Route path="/customers/:id" element={<CustomerDetail />} />
        <Route path="/faqs" element={<FAQManagement />} />
        <Route path="/orders/:status" element={<OrdersList />} />
        <Route path="/orders/view/:orderId" element={<OrderDetail />} />
        <Route path="/returns" element={<Returns />} />
        <Route path="/billing" element={<BillingCharges />} />
        <Route path="/delivery-management" element={<DeliveryManagement />} />
        <Route path="/settings" element={<AdminSettings />} />
        <Route path="/env" element={<EnvSettings />} />
        <Route path="/meta-ads" element={<MetaAdsManager />} />
        <Route path="/meta-ads/:tab" element={<MetaAdsManager />} />
        {/* Phase 5 Retention & Growth Routes */}
        {/* [DISABLED - subscriptions] */}
        {/* <Route path="/subscriptions" element={<SubscriptionsManagement />} /> */}
        <Route path="/referrals" element={<ReferralsManagement />} />
        <Route path="/recipes" element={<RecipesManagement />} />
        <Route path="/combos" element={<CombosManagement />} />
        <Route path="/gallery" element={<GalleryManagement />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </DashboardLayout>
  );
};

export default AdminRoutes;
