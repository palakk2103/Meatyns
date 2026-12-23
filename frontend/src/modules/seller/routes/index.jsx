import React, { useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { lazyWithRetry } from "@core/utils/lazyWithRetry";
import DashboardLayout from "@shared/layout/DashboardLayout";
import { setActiveRole, ROLES } from "@core/auth/activeRoleStore";
import Orders from "../pages/Orders";
import {
  HiOutlineSquares2X2,
  HiOutlineCube,
  HiOutlinePresentationChartLine,
  HiOutlineClock,
  HiOutlineCurrencyDollar,
  HiOutlineUser,
  HiOutlineTruck,
  HiOutlineArchiveBox,
  HiOutlineChartBarSquare,
  HiOutlineCreditCard,
  HiOutlineMapPin,
  HiOutlineLifebuoy,
  HiOutlineShieldCheck,
  HiOutlineClipboardDocumentList,
  // [DISABLED - seller product editing] icon for the "Bulk Upload" menu item
  // HiOutlineDocumentArrowUp,
} from "react-icons/hi2";

const Dashboard = lazyWithRetry(() => import("../pages/Dashboard"));
// Sellers only switch products ON/OFF; admin adds/edits products, prices and stock.
// [DISABLED - seller product editing] Old seller product pages. The files are
// kept; to bring them back, uncomment these imports, the menu items and the
// routes marked "[DISABLED - seller product editing]" below.
// const ProductManagement = lazyWithRetry(
//   () => import("../pages/ProductManagement"),
// );
// const StockManagement = lazyWithRetry(() => import("../pages/StockManagement"));
// const AddProduct = lazyWithRetry(() => import("../pages/AddProduct"));
// const BulkUploadProducts = lazyWithRetry(
//   () => import("../pages/BulkUploadProducts"),
// );
const ProductAvailability = lazyWithRetry(() => import("../pages/ProductAvailability"));
const StoreTiming = lazyWithRetry(() => import("../pages/StoreTiming"));
const DeliveryMethod = lazyWithRetry(() => import("../pages/DeliveryMethod"));
const CodRules = lazyWithRetry(() => import("../pages/CodRules"));
const SalesReport = lazyWithRetry(() => import("../pages/SalesReport"));
const DailyStock = lazyWithRetry(() => import("../pages/DailyStock"));
// Note: Orders is imported eagerly above to avoid dynamic import issues
const Returns = lazyWithRetry(() => import("../pages/Returns"));
const Earnings = lazyWithRetry(() => import("../pages/Earnings"));
const Analytics = lazyWithRetry(() => import("../pages/Analytics"));
const Transactions = lazyWithRetry(() => import("../pages/Transactions"));
const DeliveryTracking = lazyWithRetry(() => import("../pages/DeliveryTracking"));
const Profile = lazyWithRetry(() => import("../pages/Profile"));
const Withdrawals = lazyWithRetry(() => import("../pages/Withdrawals"));
const CodCash = lazyWithRetry(() => import("../pages/CodCash"));

const navItems = [
  { label: "Dashboard", path: "/seller", icon: HiOutlineSquares2X2, end: true },
  { label: "Products", path: "/seller/products", icon: HiOutlineCube },
  // [DISABLED - seller product editing]
  // { label: "Bulk Upload", path: "/seller/products/bulk", icon: HiOutlineDocumentArrowUp },
  // { label: "Stock", path: "/seller/inventory", icon: HiOutlineArchiveBox },
  { label: "Online Sales", path: "/seller/sales", icon: HiOutlinePresentationChartLine },
  { label: "Store Timing & Holidays", path: "/seller/store-timing", icon: HiOutlineClock },
  { label: "Daily Carcass Log", path: "/seller/daily-stock", icon: HiOutlineClipboardDocumentList },
  { label: "Orders", path: "/seller/orders", icon: HiOutlineTruck },
  { label: "Returns", path: "/seller/returns", icon: HiOutlineArchiveBox },
  { label: "Track Orders", path: "/seller/tracking", icon: HiOutlineMapPin },
  { label: "Delivery Method", path: "/seller/delivery-method", icon: HiOutlineTruck },
  { label: "COD Rules", path: "/seller/cod-rules", icon: HiOutlineCurrencyDollar },
  {
    label: "Sales Reports",
    path: "/seller/analytics",
    icon: HiOutlineChartBarSquare,
  },
  { label: "COD Cash", path: "/seller/cod-cash", icon: HiOutlineCurrencyDollar },
  {
    label: "Money Request",
    path: "/seller/withdrawals",
    icon: HiOutlineCurrencyDollar,
  },
  {
    label: "Payment History",
    path: "/seller/transactions",
    icon: HiOutlineCreditCard,
  },
  {
    label: "Earnings",
    path: "/seller/earnings",
    icon: HiOutlineCurrencyDollar,
  },
  { label: "Profile", path: "/seller/profile", icon: HiOutlineUser },
  { label: "Help & Support", path: "/seller/support", icon: HiOutlineLifebuoy },
  { label: "Privacy Policy", path: "/seller/privacy", icon: HiOutlineShieldCheck },
];

const SellerRoutes = () => {
  useEffect(() => {
    setActiveRole(ROLES.SELLER);
  }, []);

  return (
    <DashboardLayout navItems={navItems} title="Seller Panel">
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/products" element={<ProductAvailability />} />
        {/* [DISABLED - seller product editing] To restore, swap these back in for
            the ProductAvailability route above and the two redirects below:
        <Route path="/products" element={<ProductManagement />} />
        <Route path="/products/add" element={<AddProduct />} />
        <Route path="/products/bulk" element={<BulkUploadProducts />} />
        <Route path="/inventory" element={<StockManagement />} />
        */}
        <Route path="/products/*" element={<Navigate to="/seller/products" replace />} />
        <Route path="/inventory" element={<Navigate to="/seller/products" replace />} />
        <Route path="/sales" element={<SalesReport />} />
        <Route path="/store-timing" element={<StoreTiming />} />
        <Route path="/daily-stock" element={<DailyStock />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/returns" element={<Returns />} />
        <Route path="/tracking" element={<DeliveryTracking />} />
        <Route path="/delivery-method" element={<DeliveryMethod />} />
        <Route path="/cod-rules" element={<CodRules />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/transactions" element={<Transactions />} />
        <Route path="/earnings" element={<Earnings />} />
        <Route path="/withdrawals" element={<Withdrawals />} />
        <Route path="/cod-cash" element={<CodCash />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </DashboardLayout>
  );
};

export default SellerRoutes;
