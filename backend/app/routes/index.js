import customerRoute from "./customerAuth.js";
import deliveryRoute from "./deliveryAuth.js";
import adminRoute from "./adminAuth.js";
import sellerRoute from "./sellerAuth.js";
import categoryRoute from "./categoryRoutes.js";
import productRoute from "./productRoutes.js";
import cartRoute from "./cartRoutes.js";
import wishlistRoute from "./wishlistRoutes.js";
import orderRoute from "./orderRoutes.js";
import paymentRoute from "./paymentRoutes.js";
import notificationRoute from "./notificationRoutes.js";
import pushRoute from "./pushRoutes.js";
import ticketRoute from "./ticketRoutes.js";
import reviewRoute from "./reviewRoutes.js";
import faqRoute from "./faqRoutes.js";
import experienceRoute from "./experienceRoutes.js";
import offerRoute from "./offerRoutes.js";
import couponRoute from "./couponRoutes.js";
import settingsRoute from "./settingsRoutes.js";
import mapsRoute from "./mapsRoutes.js";
import mediaRoute from "./mediaRoutes.js";
import healthRoute from "./healthRoutes.js";
import metricsRoute from "./metricsRoutes.js";
import authOtpRoute from "../modules/otp/otp.routes.js";
import walletRoute from "./walletRoutes.js";
import flashDealRoute from "./flashDealRoutes.js";
import metaRoute from "./metaRoutes.js";
import posIntegrationRoute from "./posIntegrationRoutes.js";
// [DISABLED - subscriptions] To restore: uncomment this import and the /subscriptions mount below.
// import subscriptionRoute from "./subscriptionRoutes.js";
import referralRoute from "./referralRoutes.js";
import recipeRoute from "./recipeRoutes.js";
import comboRoute from "./comboRoutes.js";
import deliveryZoneRoute from "./deliveryZoneRoutes.js";
import {
    galleryPublicRouter as galleryPublicRoute,
    galleryAdminRouter as galleryAdminRoute,
} from "./galleryRoutes.js";
import {
    dailyStockSellerRouter as dailyStockSellerRoute,
    dailyStockAdminRouter as dailyStockAdminRoute,
} from "./dailyStockRoutes.js";

import express from "express";
import { cityPricingAdminRouter } from "./cityPricingRoutes.js";
import {
  deliveryConfigAdminRouter,
  deliveryConfigSellerRouter,
  delhiveryWebhookRouter,
} from "./deliveryConfigRoutes.js";
import {
  paymentConfigAdminRouter,
  paymentConfigSellerRouter,
} from "./paymentConfigRoutes.js";
import { salesReportAdminRouter, salesReportSellerRouter } from "./salesReportRoutes.js";
import {
  codCashRiderRouter,
  codCashSellerRouter,
  codCashAdminRouter,
} from "./codCashRoutes.js";

const setupRoutes = (app) => {
    const router = express.Router();

    // Health and metrics endpoints (no /api prefix for standard paths)
    app.use("/health", healthRoute);
    app.use("/metrics", metricsRoute);

    router.use("/customer", customerRoute);
    // COD cash: rider -> outlet -> admin share (mounted before /delivery, /seller, /admin)
    router.use("/delivery/cod-outlets", codCashRiderRouter);
    router.use("/seller/cod-cash", codCashSellerRouter);
    router.use("/admin/cod-cash", codCashAdminRouter);
    router.use("/delivery", deliveryRoute);
    // categoryRoute is mounted twice on purpose:
    //   /admin/categories → admin category management (auth enforced inside the router)
    //   /categories       → public category browsing (read-only handlers)
    // Same router, two URL surfaces. Do not deduplicate without coordinated frontend changes.
    router.use("/admin/categories", categoryRoute);
    // Must precede the generic "/admin" mount so gallery admin paths resolve here.
    router.use("/admin/gallery", galleryAdminRoute);
    router.use("/gallery", galleryPublicRoute);
    // Daily carcass stock log. Must precede the generic "/admin" and "/seller" mounts.
    router.use("/admin/daily-stock", dailyStockAdminRoute);
    router.use("/seller/daily-stock", dailyStockSellerRoute);
    router.use("/admin/city-pricing", cityPricingAdminRouter);
    router.use("/admin/delivery-config", deliveryConfigAdminRouter);
    router.use("/seller/delivery-config", deliveryConfigSellerRouter);
    router.use("/admin/payment-config", paymentConfigAdminRouter);
    router.use("/seller/payment-config", paymentConfigSellerRouter);
    router.use("/webhooks/delhivery", delhiveryWebhookRouter);
    router.use("/admin/sales-report", salesReportAdminRouter);
    router.use("/seller/sales-report", salesReportSellerRouter);
    router.use("/admin", adminRoute);
    router.use("/seller", sellerRoute);
    router.use("/settings", settingsRoute);
    router.use("/categories", categoryRoute);
    router.use("/products", productRoute);
    router.use("/cart", cartRoute);
    router.use("/wishlist", wishlistRoute);
    router.use("/orders", orderRoute);
    router.use("/payments", paymentRoute);
    router.use("/wallet", walletRoute);
    router.use("/maps", mapsRoute);
    router.use("/media", mediaRoute);
    // experienceRoute, offerRoute, couponRoute are mounted at "/" intentionally:
    // each of these routers declares ABSOLUTE paths internally (e.g.
    //   router.get("/experience", ...), router.get("/offers", ...),
    //   router.get("/admin-offers", ...), router.get("/admin/coupons", ...))
    // Mounting them under an explicit prefix would double the path
    // ("/offers/offers", etc.) and break every existing frontend caller.
    // The right cleanup is to rewrite each router to use a relative prefix
    // and update the frontend in the same PR. Until then, keep the "/" mount.
    router.use("/", experienceRoute);
    router.use("/", offerRoute);
    router.use("/", couponRoute);
    router.use("/", flashDealRoute);
    router.use("/notifications", notificationRoute);
    router.use("/auth/otp", authOtpRoute);
    router.use("/push", pushRoute);
    router.use("/tickets", ticketRoute);
    router.use("/reviews", reviewRoute);
    router.use("/admin/faqs", faqRoute);
    router.use("/public/faqs", faqRoute); // For public access without admin prefix
    router.use("/admin/meta", metaRoute);
    router.use("/meta", metaRoute);
    router.use("/v1/integrations/pos", posIntegrationRoute);
    router.use("/integrations/pos", posIntegrationRoute);
    // [DISABLED - subscriptions]
    // router.use("/subscriptions", subscriptionRoute);
    router.use("/referrals", referralRoute);
    router.use("/recipes", recipeRoute);
    router.use("/combos", comboRoute);
    router.use("/admin/delivery-zones", deliveryZoneRoute);
    router.use("/delivery-zones", deliveryZoneRoute);

    app.use("/api", router);
}
export default setupRoutes;
