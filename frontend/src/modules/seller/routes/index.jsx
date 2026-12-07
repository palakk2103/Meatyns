import React, { useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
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

const Dashboard = React.lazy(() => import("../pages/Dashboard"));
// Sellers only switch products ON/OFF; admin adds/edits products, prices and stock.
// [DISABLED - seller product editing] Old seller product pages. The files are
// kept; to bring them back, uncomment these imports, the menu items and the
// routes marked "[DISABLED - seller product editing]" below.
// const ProductManagement = React.lazy(
//   () => import("../pages/ProductManagement"),
// );
// const StockManagement = React.lazy(() => import("../pages/StockManagement"));
// const AddProduct = React.lazy(() => import("../pages/AddProduct"));
// const BulkUploadProducts = React.lazy(
//   () => import("../pages/BulkUploadProducts"),
// );
const ProductAvailability = React.lazy(() => import("../pages/ProductAvailability"));
const StoreTiming = React.lazy(() => import("../pages/StoreTiming"));
const DeliveryMethod = React.lazy(() => import("../pages/DeliveryMethod"));
const CodRules = React.lazy(() => import("../pages/CodRules"));
const SalesReport = React.lazy(() => import("../pages/SalesReport"));
const DailyStock = React.lazy(() => import("../pages/DailyStock"));
// Note: Orders is imported eagerly above to avoid dynamic import issues
const Returns = React.lazy(() => import("../pages/Returns"));
const Earnings = React.lazy(() => import("../pages/Earnings"));
const Analytics = React.lazy(() => import("../pages/Analytics"));
const Transactions = React.lazy(() => import("../pages/Transactions"));
const DeliveryTracking = React.lazy(() => import("../pages/DeliveryTracking"));
const Profile = React.lazy(() => import("../pages/Profile"));
const Withdrawals = React.lazy(() => import("../pages/Withdrawals"));
const CodCash = React.lazy(() => import("../pages/CodCash"));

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
