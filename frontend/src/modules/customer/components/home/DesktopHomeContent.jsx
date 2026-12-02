import MascotTagline from "../shared/MascotTagline";
import React from "react";
import { useNavigate } from "react-router-dom";
import { useServingOutlet } from "../../hooks/useServingOutlet";
import {
  ShieldCheck,
  Snowflake,
  Truck,
  Sparkles,
  Clock,
  ChevronRight,
  Award,
  Heart,
} from "lucide-react";
import { useCart } from "../../context/CartContext";
import { toast } from "sonner";
import HotDealsSection from "./HotDealsSection";
import TopPicksSection from "./TopPicksSection";
import EggsSection from "./EggsSection";
import MasalaSection from "./MasalaSection";
import TrendingCategoriesSection from "./TrendingCategoriesSection";
import TrustFeaturesBanner from "./TrustFeaturesBanner";
import QuickCategoryRow from "./QuickCategoryRow";
import GalleryPreviewSection from "../gallery/GalleryPreviewSection";
import { getDefaultVariantDisplay } from "../../utils/variantDisplay";
import { ARRIVING_SHORTLY, isProductBuyable } from "@shared/utils/productAvailability";

const DesktopHomeContent = ({ products = [], categories = [], heroConfig }) => {
  const servingOutlet = useServingOutlet();
  const navigate = useNavigate();
  const { addToCart } = useCart();

  const handleAddToCart = (item) => {
    addToCart({
      ...(item.raw || item),
      image: item.image,
      variantSku: item.variantSku || "",
      id: item.id || item._id,
      _id: item.id || item._id,
    });
    toast.success(`${item.name} added to cart!`);
  };

  // Product with the biggest REAL discount (on the variant the product sheet
  // opens with). No fake percentage: if nothing is discounted, the card hides.
  const todaysDealProduct = React.useMemo(() => {
    if (!products || products.length === 0) return null;
    let best = null;
    for (const p of products) {
      if (!p) continue;
      const d = getDefaultVariantDisplay(p);
      if (!(d.mrp > d.price && d.price > 0)) continue;
      const pct = Math.round(((d.mrp - d.price) / d.mrp) * 100);
      if (pct <= 0 || (best && best.discountPercent >= pct)) continue;
      best = {
        raw: p,
        variantSku: d.variantSku,
        id: p._id || p.id,
        _id: p._id || p.id,
        name: p.name,
        image: p.mainImage || p.image,
        weight: d.weight,
        price: d.price,
        originalPrice: d.mrp,
        discountPercent: pct,
      };
    }
    return best;
  }, [products]);

  const [activeBannerIdx, setActiveBannerIdx] = React.useState(0);

  const heroBanners = React.useMemo(() => {
    return (heroConfig?.banners?.items || []).filter((b) => b && b.imageUrl);
  }, [heroConfig]);

  const totalHeroSlides = heroBanners.length > 0 ? heroBanners.length : 1;

  React.useEffect(() => {
    if (totalHeroSlides <= 1) return;
    const timer = setInterval(() => {
      setActiveBannerIdx((prev) => (prev + 1) % totalHeroSlides);
    }, 5000);
    return () => clearInterval(timer);
  }, [totalHeroSlides]);

  const currentHeroBanner =
    heroBanners.length > 0
      ? heroBanners[activeBannerIdx % heroBanners.length]
      : null;

  const deal = todaysDealProduct;

  const handleHeroBannerClick = (e) => {
    e?.stopPropagation?.();
    if (!currentHeroBanner) {
      navigate("/category/all");
      return;
    }
    if (currentHeroBanner.linkType === "category" && currentHeroBanner.linkValue) {
      navigate(`/category/${currentHeroBanner.linkValue}`);
    } else if (
      currentHeroBanner.linkType === "product" &&
      currentHeroBanner.linkValue
    ) {
      navigate(`/product/${currentHeroBanner.linkValue}`);
    } else {
      navigate("/category/all");
    }
  };

  const desktopHeadline = (currentHeroBanner?.headline || currentHeroBanner?.title || "").trim();
  const desktopSubheadline = (currentHeroBanner?.subheadline || currentHeroBanner?.subtitle || "").trim();
  const hasDesktopText = Boolean(desktopHeadline || desktopSubheadline);
  const isFullGraphicDesktopBanner =
    currentHeroBanner &&
    currentHeroBanner.imageUrl &&
    !hasDesktopText;

  return (
    <div className="w-full flex flex-col lg:flex-row gap-6 p-4 lg:p-6 select-none">
      {/* ──── CENTER / MAIN COLUMN ──── */}
      <div className="flex-1 min-w-0 flex flex-col gap-6">
        {/* Top Hero Banner matching Reference Screenshot or Admin Upload */}
        <div
          onClick={handleHeroBannerClick}
          className="relative w-full h-[320px] sm:h-[350px] lg:h-[360px] rounded-2xl sm:rounded-3xl overflow-hidden shadow-xs border border-slate-100 cursor-pointer group bg-[#F9F6F0]"
        >
          {isFullGraphicDesktopBanner ? (
            <div className="w-full h-full bg-slate-100 flex items-center justify-center overflow-hidden">
              <img
                src={currentHeroBanner.imageUrl}
                alt="Promotion Banner"
                className="w-full h-full object-cover select-none pointer-events-none group-hover:scale-[1.01] transition-transform duration-700"
                loading="eager"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = "/banners/hero_platter_clean.jpg";
                }}
              />
            </div>
          ) : currentHeroBanner?.imageUrl ? (
            <div className="relative w-full h-full overflow-hidden flex items-center">
              <img
                src={currentHeroBanner.imageUrl}
                alt={desktopHeadline || "Promotion Banner"}
                className="absolute inset-0 w-full h-full object-cover select-none pointer-events-none group-hover:scale-[1.01] transition-transform duration-700"
                loading="eager"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = "/banners/hero_platter_clean.jpg";
                }}
              />
              {/* Text overlay over banner (no dark opacity layer) */}
              <div className="relative z-10 max-w-lg p-8 lg:p-12 flex flex-col items-start gap-2.5">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#111111] bg-[#FAB82C] px-3.5 py-1 rounded-full shadow-xs">
                  SPECIAL OFFER
                </span>

                {desktopHeadline && (
                  <h2 className="text-3xl lg:text-4xl font-normal font-anton tracking-wide text-white uppercase leading-[1.12] drop-shadow-md">
                    {desktopHeadline}
                  </h2>
                )}

                <div className="w-12 h-1 bg-[#FAB82C] rounded-full my-0.5" />

                {desktopSubheadline && (
                  <p className="text-amber-50/90 text-sm font-semibold max-w-md leading-relaxed drop-shadow-sm">
                    {desktopSubheadline}
                  </p>
                )}

                <div className="pt-2">
                  <button
                    type="button"
                    className="inline-flex items-center gap-2 px-5 py-2 rounded-full bg-[#FAB82C] hover:bg-[#F2B022] text-[#111111] text-xs font-black tracking-wide uppercase transition-all shadow-sm active:scale-95 cursor-pointer"
                  >
                    <span>SHOP NOW</span>
                    <ChevronRight size={14} className="stroke-[3]" />
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-full h-full p-6 sm:p-8 lg:p-10 flex flex-col justify-center">
              {/* Fresh Meat & Seafood Platter Artwork on the right */}
              <div
                className="absolute right-0 top-0 bottom-0 w-1/2 lg:w-3/5 bg-no-repeat bg-right bg-cover pointer-events-none opacity-100 group-hover:scale-[1.02] transition-transform duration-700"
                style={{
                  backgroundImage: `url('${currentHeroBanner?.imageUrl || "/banners/hero_platter_clean.jpg"}')`,
                  maskImage:
                    "linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,1) 4%, rgba(0,0,0,1) 100%)",
                  WebkitMaskImage:
                    "linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,1) 4%, rgba(0,0,0,1) 100%)",
                }}
              />

              {/* Script Accent Top Right */}
              <div className="absolute top-6 right-8 z-10 hidden sm:flex flex-col items-end pointer-events-none">
                <span className="font-serif italic text-sm lg:text-base font-black text-[#111111] drop-shadow-xs flex items-center gap-1">
                  Good Food Good Health{" "}
                  <Heart size={14} className="fill-[#C81017] text-[#C81017]" />
                </span>
              </div>

              {/* Official Meatyns Chef Mascot */}
              <div className="absolute right-4 sm:right-10 lg:right-16 bottom-0 top-4 z-10 hidden sm:flex items-end justify-center pointer-events-none">
                <img
                  src="/mascot/chef_mascot.png"
                  alt="Meatyns Chef Mascot"
                  className="h-[76%] lg:h-[80%] max-w-[220px] lg:max-w-[270px] object-contain drop-shadow-[0_12px_24px_rgba(0,0,0,0.22)] group-hover:scale-105 transition-transform duration-500"
                  loading="eager"
                />
<MascotTagline size="lg" />
              </div>

              {/* Hero Left Content */}
              <div className="relative z-10 max-w-sm sm:max-w-md lg:max-w-lg flex flex-col items-start gap-2">
                {/* Tagline Pill */}
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-white bg-[#C81017] px-3 py-1 rounded-full shadow-xs">
                  PREMIUM QUALITY
                </span>

                {/* Main Headline */}
                <h2 className="text-2xl sm:text-3xl lg:text-4xl font-normal font-anton tracking-wide text-[#111111] uppercase leading-[1.12]">
                  {desktopHeadline ? (
                    <span>{desktopHeadline}</span>
                  ) : (
                    <>
                      FRESH CHICKEN, MEAT &amp;
                      <br />
                      SEAFOOD
                    </>
                  )}
                </h2>

                {/* Small yellow accent bar */}
                <div className="w-12 h-1 bg-[#FAB82C] rounded-full my-0.5" />

                {/* Subtitle */}
                <p className="text-slate-600 text-xs sm:text-sm font-semibold max-w-md leading-relaxed">
                  {desktopSubheadline || "Farm fresh • Hygienically packed • Delivered to your doorstep"}
                </p>

                {/* 3 Value Props */}
                <div className="flex flex-wrap items-center gap-5 sm:gap-7 mt-2 pt-2 border-t border-slate-200/60 w-full">
                  <div className="flex items-center gap-2 text-[#111111]">
                    <div className="w-7 h-7 rounded-full border border-slate-300 bg-white flex items-center justify-center shrink-0">
                      <ShieldCheck size={15} className="text-[#111111] stroke-[2.2]" />
                    </div>
                    <span className="text-[11px] font-bold leading-tight">
                      100% Fresh
                      <br />
                      &amp; Natural
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[#111111]">
                    <div className="w-7 h-7 rounded-full border border-slate-300 bg-white flex items-center justify-center shrink-0">
                      <Snowflake size={15} className="text-[#111111] stroke-[2.2]" />
                    </div>
                    <span className="text-[11px] font-bold leading-tight">
                      Chilled
                      <br />
                      Always
                    </span>
                  </div>

                  <div className="flex items-center gap-2 text-[#111111]">
                    <div className="w-7 h-7 rounded-full border border-slate-300 bg-white flex items-center justify-center shrink-0">
                      <Truck size={15} className="text-[#111111] stroke-[2.2]" />
                    </div>
                    <span className="text-[11px] font-bold leading-tight">
                      Fast Delivery
                      <br />
                      {servingOutlet?.etaLabel || "15–30 mins"}
                    </span>
                  </div>
                </div>

                {/* CTA Button */}
                <button
                  type="button"
                  onClick={handleHeroBannerClick}
                  className="mt-2.5 px-6 py-2.5 rounded-full bg-[#FAB82C] hover:bg-[#E5A720] text-[#111111] font-black text-xs tracking-wider uppercase shadow-xs transition-all cursor-pointer flex items-center gap-2 active:scale-95 border-0"
                >
                  <span>SHOP NOW</span>
                  <span className="text-sm font-black">&rarr;</span>
                </button>
              </div>
            </div>
          )}

          {/* Carousel Pagination Dots at Bottom Center */}
          {totalHeroSlides > 1 && (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1.5 z-20 pointer-events-none">
              {heroBanners.map((_, dotIdx) => (
                <span
                  key={dotIdx}
                  className={`transition-all duration-300 rounded-full ${
                    activeBannerIdx === dotIdx
                      ? "w-4 h-1.5 bg-[#FAB82C]"
                      : "w-1.5 h-1.5 bg-slate-300"
                  }`}
                />
              ))}
            </div>
          )}
        </div>

        {/* ──── QUICK CATEGORIES ROW (SINGLE ROW ON DESKTOP) ──── */}
        <div className="-mt-1">
          <QuickCategoryRow categories={categories} singleRow={true} />
        </div>

        {/* ──── 📸 GALLERY – OUR JOURNEY & MOMENTS (admin-managed; hides itself when disabled/empty) ──── */}
        <GalleryPreviewSection />

        {/* ──── 1. 🔥 HOT DEALS SECTION ──── */}
        <HotDealsSection products={products} />

        {/* ──── 2. ⭐ TOP PICKS FOR YOU SECTION ──── */}
        <TopPicksSection products={products} />

        {/* ──── 2b. 🥚 FRESH EGGS SECTION ──── */}
        <EggsSection categories={categories} />

        {/* ──── 2c. 🌶️ MASALA & SPICE MIXES SECTION ──── */}
        <MasalaSection categories={categories} />

        {/* ──── 3. 📈 TRENDING NOW SECTION ──── */}
        <TrendingCategoriesSection categories={categories} />

        {/* ──── 4. 🛡️ TRUST & VALUE PROPOSITIONS BANNER ──── */}
        <TrustFeaturesBanner />
      </div>

      {/* ──── RIGHT COLUMN (SIDEBAR RAIL) ──── */}
      <div className="w-full lg:w-72 xl:w-80 shrink-0 flex flex-col gap-4 lg:sticky lg:top-[84px] lg:self-start lg:max-h-[calc(100vh-100px)] lg:overflow-y-auto no-scrollbar">
        {/* Card 1: "Good Food Good Health" Promo Card */}
        <div className="relative bg-white rounded-2xl p-5 border border-slate-100 overflow-hidden shadow-xs">
          <div className="relative z-10 max-w-[170px] flex flex-col items-start gap-1.5">
            <h4 className="text-xl font-black text-[#111111] leading-tight">
              Good Food
              <br />
              <span className="text-[#C81017]">Good Health</span>
            </h4>
            <p className="text-[11.5px] text-slate-500 font-medium leading-relaxed">
              Clean, fresh &amp; safe meat and fish for your family.
            </p>
            <button
              onClick={() => navigate("/about")}
              className="mt-1.5 px-4 py-1.5 rounded-full bg-[#FAB82C] hover:bg-[#E5A720] text-[#111111] text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer border-0 shadow-xs"
            >
              <span>Know More</span>
              <span>&rarr;</span>
            </button>
          </div>
          {/* Right illustration image */}
          <div
            className="absolute -right-3 -bottom-2 w-32 h-32 bg-contain bg-no-repeat pointer-events-none"
            style={{
              backgroundImage:
                "url('https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&q=80&w=250')",
              maskImage:
                "radial-gradient(circle at center, rgba(0,0,0,1) 45%, rgba(0,0,0,0) 80%)",
              WebkitMaskImage:
                "radial-gradient(circle at center, rgba(0,0,0,1) 45%, rgba(0,0,0,0) 80%)",
            }}
          />
        </div>

        {/* Card 2: "Today's Deal" Card (100% Dynamic Highest Discount Product) */}
        {deal && (
        <div className="bg-white rounded-2xl p-4 border border-slate-100 shadow-xs flex flex-col gap-3">
          {/* Header */}
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock size={16} className="text-[#C81017] stroke-[2.4]" />
              <span className="text-sm font-bold text-[#111111]">
                Today's Deal
              </span>
            </div>
            <span className="text-[10px] font-bold text-[#C81017] bg-rose-50 border border-rose-100 px-2 py-0.5 rounded-full">
              {deal.discountPercent ? `${deal.discountPercent}% OFF` : "Best Deal"}
            </span>
          </div>

          {/* Deal Item */}
          <div
            onClick={() =>
              (deal._id || deal.id) && navigate(`/product/${deal._id || deal.id}`)
            }
            className="flex items-center gap-3 p-2 rounded-xl bg-slate-50/70 border border-slate-100 hover:bg-slate-100/70 transition-colors cursor-pointer group"
          >
            <img
              src={
                deal.image ||
                "https://images.unsplash.com/photo-1604503468506-a8da13d82791?auto=format&fit=crop&q=80&w=160&h=160"
              }
              alt={deal.name}
              className="w-16 h-16 rounded-lg object-cover shrink-0 select-none group-hover:scale-105 transition-transform"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#111111] truncate group-hover:text-[#C81017] transition-colors">
                  {deal.name}
                </span>
                <ChevronRight
                  size={13}
                  className="text-slate-400 shrink-0 group-hover:translate-x-0.5 transition-transform"
                />
              </div>
              {deal.weight && (
                <span className="text-[10px] text-slate-400 block -mt-0.5">
                  ({deal.weight})
                </span>
              )}

              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-sm font-bold text-[#111111]">
                  ₹{deal.price}
                </span>
                {deal.originalPrice &&
                  Number(deal.originalPrice) > Number(deal.price) && (
                    <span className="text-[11px] text-slate-400 line-through">
                      ₹{deal.originalPrice}
                    </span>
                  )}
              </div>
            </div>
          </div>

          {deal.raw?.isStoreOpen === false ||
          deal.raw?.sellerId?.isStoreOpen === false ||
          !isProductBuyable(deal.raw || deal) ? (
            <button
              type="button"
              disabled
              className="w-full py-2.5 px-3 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold border border-slate-200 cursor-not-allowed"
            >
              {deal.raw?.isStoreOpen === false || deal.raw?.sellerId?.isStoreOpen === false
                ? "Store Closed"
                : ARRIVING_SHORTLY}
            </button>
          ) : (
          <button
            type="button"
            onClick={() => handleAddToCart(deal)}
            className="w-full py-2.5 px-3 rounded-xl bg-[#C81017] hover:bg-[#B30E14] text-white text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer border-0 shadow-xs active:scale-[0.98]"
          >
            <span>Add to Cart</span>
          </button>
          )}
        </div>
        )}

        {/* Card 3: 3 Trust Features Card matching reference */}
        <div className="bg-white rounded-2xl p-4 border border-slate-100 shadow-xs flex flex-col gap-3.5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-[#FAB82C]/20 flex items-center justify-center text-[#B45309] shrink-0">
              <ShieldCheck size={18} />
            </div>
            <div>
              <h5 className="text-xs font-bold text-[#111111] leading-tight">
                Premium Quality
              </h5>
              <p className="text-[10.5px] text-slate-500 font-medium leading-none mt-0.5">
                Only the best, always.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-[#FAB82C]/20 flex items-center justify-center text-[#B45309] shrink-0">
              <Award size={18} />
            </div>
            <div>
              <h5 className="text-xs font-bold text-[#111111] leading-tight">
                Freshly Sourced
              </h5>
              <p className="text-[10.5px] text-slate-500 font-medium leading-none mt-0.5">
                From trusted vendors.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-[#FAB82C]/20 flex items-center justify-center text-[#B45309] shrink-0">
              <Snowflake size={18} />
            </div>
            <div>
              <h5 className="text-xs font-bold text-[#111111] leading-tight">
                Chilled &amp; Safe
              </h5>
              <p className="text-[10.5px] text-slate-500 font-medium leading-none mt-0.5">
                Maintains freshness.
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default React.memo(DesktopHomeContent);
