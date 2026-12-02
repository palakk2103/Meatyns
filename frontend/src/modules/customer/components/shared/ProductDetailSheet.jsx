import React, { useEffect, useRef, useState, useMemo } from 'react';
import { motion, AnimatePresence, useAnimation, useDragControls } from 'framer-motion';
import { Link } from 'react-router-dom';
import { X, ChevronDown, Share2, Heart, Search, Clock, Minus, Plus, ShoppingBag, Star, MessageSquare, ArrowLeft, ChevronRight, FileText } from 'lucide-react';
import { useProductDetail } from '../../context/ProductDetailContext';
import { useCart } from '../../context/CartContext';
import { useWishlist } from '../../context/WishlistContext';
import { useToast } from '@shared/components/ui/Toast';
import { useSettings } from '@core/context/SettingsContext';
import { cn } from '@/lib/utils';
import { applyCloudinaryTransform } from '@/core/utils/imageUtils';
import { customerApi } from '../../services/customerApi';

const cleanProductName = (n) =>
    String(n ?? '').replace(/[\s(\-–,]*\b\d+\s*packs?\b[\s)]*/gi, ' ').replace(/\s{2,}/g, ' ').trim() || String(n ?? '');
import { Button } from '@/components/ui/button';
import ServingOutletStrip from './ServingOutletStrip';
import { useServingOutlet } from '../../hooks/useServingOutlet';
import { Loader2 } from 'lucide-react';
import { ARRIVING_SHORTLY, firstBuyableVariant, isProductBuyable, isVariantBuyable } from '@shared/utils/productAvailability';

const parseWeightToGramsOrUnits = (name) => {
    if (!name) return { value: 1, unit: 'unit' };
    const cleanName = name.toLowerCase().trim();
    const match = cleanName.match(/^([\d.]+)\s*(kg|g|pack|packet|pc|pcs|unit|ltr|ml)?/);
    if (!match) return { value: 1, unit: 'unit' };
    const value = parseFloat(match[1]) || 1;
    const unit = match[2] || 'unit';
    if (unit === 'kg') return { value: value * 1000, unit: 'g' };
    if (unit === 'ltr') return { value: value * 1000, unit: 'ml' };
    return { value, unit };
};

const getCalculatedVariantPrice = (product, variant) => {
    if (!product) return 0;
    if (!variant) return Number(product.salePrice || product.price || 0);
    const variantPrice = Number(variant.salePrice || variant.price || 0);
    const baseProductPrice = Number(product.salePrice || product.price || 0);
    
    if (variantPrice > 0 && variantPrice !== baseProductPrice) {
        return variantPrice;
    }
    
    const baseVariant = product.variants?.[0];
    if (!baseVariant || baseVariant.sku === variant.sku) {
        return variantPrice || baseProductPrice;
    }
    
    const baseWeight = parseWeightToGramsOrUnits(baseVariant.name);
    const selectedWeight = parseWeightToGramsOrUnits(variant.name);
    
    if (baseWeight.unit === selectedWeight.unit && baseWeight.value > 0) {
        const ratio = selectedWeight.value / baseWeight.value;
        const basePrice = Number(baseVariant.salePrice || baseVariant.price || baseProductPrice);
        return Math.round(basePrice * ratio);
    }
    return variantPrice || baseProductPrice;
};

const getCalculatedVariantOriginalPrice = (product, variant) => {
    if (!product) return 0;
    if (!variant) return Number(product.originalPrice || product.price || 0);
    const variantOriginalPrice = Number(variant.price || 0);
    const baseProductOriginalPrice = Number(product.originalPrice || product.price || 0);
    
    if (variantOriginalPrice > 0 && variantOriginalPrice !== baseProductOriginalPrice) {
        return variantOriginalPrice;
    }
    
    const baseVariant = product.variants?.[0];
    if (!baseVariant || baseVariant.sku === variant.sku) {
        return variantOriginalPrice || baseProductOriginalPrice;
    }
    
    const baseWeight = parseWeightToGramsOrUnits(baseVariant.name);
    const selectedWeight = parseWeightToGramsOrUnits(variant.name);
    
    if (baseWeight.unit === selectedWeight.unit && baseWeight.value > 0) {
        const ratio = selectedWeight.value / baseWeight.value;
        const baseOriginalPrice = Number(baseVariant.price || baseProductOriginalPrice);
        return Math.round(baseOriginalPrice * ratio);
    }
    return variantOriginalPrice || baseProductOriginalPrice;
};

// Cache of full product details so re-opening a product is instant
const productDetailCache = new Map();

const mergeFullProduct = (prev, full) => {
    if (!prev) return full;
    return {
        ...prev,
        ...full,
        description: full.description || prev.description,
        id: full._id || prev.id,
        _id: full._id || prev._id,
    };
};

// Phones/tablets always get the full-page view. Width alone isn't reliable:
// "Desktop site" mode, some Android browsers and landscape phones report >=768px,
// which used to show the old centered popup instead of the full page.
const MOBILE_DETAIL_QUERY = "(max-width: 767px), (pointer: coarse) and (hover: none)";
const getIsMobileDetail = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(MOBILE_DETAIL_QUERY).matches
        : false;
const useIsMobileDetail = () => {
    const [isMobile, setIsMobile] = useState(getIsMobileDetail);
    useEffect(() => {
        if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
        const mql = window.matchMedia(MOBILE_DETAIL_QUERY);
        const onChange = () => setIsMobile(mql.matches);
        onChange();
        if (mql.addEventListener) mql.addEventListener("change", onChange);
        else mql.addListener(onChange);
        return () => {
            if (mql.removeEventListener) mql.removeEventListener("change", onChange);
            else mql.removeListener(onChange);
        };
    }, []);
    return isMobile;
};

const ProductDetailSheet = () => {
    const isMobileDetail = useIsMobileDetail();
    const { selectedProduct, isOpen, closeProduct, setSelectedProduct } = useProductDetail();
    const servingOutlet = useServingOutlet();
    const { cart, cartCount, addToCart, updateQuantity, removeFromCart } = useCart();
    const { toggleWishlist: toggleWishlistGlobal, isInWishlist } = useWishlist();
    const { showToast } = useToast();
    const { settings } = useSettings();
    const supportEmail = settings?.supportEmail || 'meatyns2023@gmail.com';

    // Controls for sheet animation
    const controls = useAnimation();
    // Mobile always opens directly in the full-page view (no intermediate card)
    const isExpanded = true;
    const setIsExpanded = () => {};
    const [selectedVariant, setSelectedVariant] = useState(null);
    const [detailsLoading, setDetailsLoading] = useState(false);
    const [activeImageIndex, setActiveImageIndex] = useState(0);

    const [reviews, setReviews] = useState([]);
    const [reviewLoading, setReviewLoading] = useState(true);
    const [isSubmittingReview, setIsSubmittingReview] = useState(false);
    const [newReview, setNewReview] = useState({ rating: 5, comment: '' });
    const [expandedSections, setExpandedSections] = useState(['description']); // Start with description open

    const toggleSection = (section) => {
        setExpandedSections(prev => 
            prev.includes(section) 
                ? prev.filter(s => s !== section) 
                : [...prev, section]
        );
    };

    const scrollRef = useRef(null);
    const desktopRightScrollRef = useRef(null);

    const allImages = useMemo(() => {
        if (!selectedProduct) return [];
        const images = [];
        if (selectedProduct.mainImage) images.push(selectedProduct.mainImage);
        else if (selectedProduct.image) images.push(selectedProduct.image);

        if (selectedProduct.galleryImages && Array.isArray(selectedProduct.galleryImages)) {
            images.push(...selectedProduct.galleryImages);
        }
        return images.length > 0
          ? images
          : [
              "https://images.unsplash.com/photo-1607623814075-e51df1bdc82f?auto=format&fit=crop&q=80&w=400&h=400",
            ];
    }, [selectedProduct]);

    // Update variant when product changes & auto-fetch full product details if description is missing
    useEffect(() => {
        if (!selectedProduct) return;
        setExpandedSections(['description']);

        if (selectedProduct.variants && selectedProduct.variants.length > 0) {
            setSelectedVariant(firstBuyableVariant(selectedProduct) || selectedProduct.variants[0]);
        } else {
            setSelectedVariant(null);
        }
        setActiveImageIndex(0);

        const prodId = String(selectedProduct._id || selectedProduct.id || "").trim();
        if (prodId) {
            fetchReviews(prodId);

            // Use cached full details instantly (if we've opened this product before)
            const cached = productDetailCache.get(prodId);
            if (cached && setSelectedProduct) {
                setSelectedProduct((prev) => mergeFullProduct(prev, cached));
            }

            // Fetch full product details from backend to ensure description and attributes are fully populated
            setDetailsLoading(!cached);
            customerApi.getProductById(prodId)
                .then((res) => {
                    const full = res.data?.result || res.data?.product;
                    if (full) {
                        productDetailCache.set(prodId, full);
                        if (setSelectedProduct) {
                            setSelectedProduct((prev) => {
                                const prevId = String(prev?._id || prev?.id || "");
                                if (prev && prevId !== prodId) return prev; // user switched product
                                return mergeFullProduct(prev, full);
                            });
                        }
                    }
                })
                .catch(() => {})
                .finally(() => setDetailsLoading(false));
        }
    }, [selectedProduct?._id, selectedProduct?.id]);

    useEffect(() => {
        const variants = selectedProduct?.variants || [];
        if (!variants.length) return;
        // Keep the picked variant in step with fresh data, and move off one
        // that has just been switched off when another can be bought.
        const fresh = selectedVariant
            ? variants.find((v) => (v.sku || v.name) === (selectedVariant.sku || selectedVariant.name))
            : null;
        if (fresh && (isVariantBuyable(selectedProduct, fresh) || !firstBuyableVariant(selectedProduct))) {
            if (fresh !== selectedVariant) setSelectedVariant(fresh);
            return;
        }
        setSelectedVariant(firstBuyableVariant(selectedProduct) || variants[0]);
    }, [selectedProduct?.variants]);

    const fetchReviews = async (productId) => {
        try {
            setReviewLoading(true);
            const res = await customerApi.getProductReviews(productId);
            if (res.data.success) {
                setReviews(res.data.results);
            }
        } catch (error) {
            console.error("Fetch reviews error:", error);
        } finally {
            setReviewLoading(false);
        }
    };

    const handleReviewSubmit = async (e) => {
        e.preventDefault();
        if (!newReview.comment.trim()) return;

        try {
            setIsSubmittingReview(true);
            const res = await customerApi.submitReview({
                productId: selectedProduct.id,
                rating: newReview.rating,
                comment: newReview.comment
            });
            if (res.data.success) {
                showToast("Review submitted for moderation", "success");
                setNewReview({ rating: 5, comment: '' });
            }
        } catch (error) {
            showToast(error.response?.data?.message || "Failed to submit review", "error");
        } finally {
            setIsSubmittingReview(false);
        }
    };

    // If no product selected, don't render anything (well, Context handles isOpen, but still good check)
    // Removed early return to satisfy Rules of Hooks (hooks must be called in same order)
    // if (!selectedProduct && !isOpen) return null;

    // Strip raw RTF/RTF-like codes from description strings from the backend
    const cleanDescription = (text) => {
        if (!text) return null;
        // Detect RTF format
        if (text.trim().startsWith('{\\rtf') || text.includes('\\par')) {
            // Extract readable text: remove RTF control words and braces
            return text
                .replace(/\{\\[^}]*\}/g, '') // Remove groups like {\rtf1 ...}
                .replace(/\\[a-z]+\d*\s?/gi, '') // Remove control words like \par \b \fs22
                .replace(/[{}]/g, '') // Remove remaining braces
                .replace(/\\'/g, "'") // Replace escaped apostrophes
                .replace(/\s+/g, ' ') // Normalize whitespace
                .trim();
        }
        return text;
    };

    const selectedProductId = String(selectedProduct?.id || selectedProduct?._id || "").trim();
    const variantKey = String(selectedVariant?.sku || selectedVariant?.name || "").trim();
    const cartItem = selectedProductId
        ? cart.find(
            (item) =>
                `${item.id || item._id}::${String(item.variantSku || "").trim()}` ===
                `${selectedProductId}::${variantKey || ""}`,
        )
        : null;
    const quantity = cartItem ? (Number(cartItem.quantity) || 0) : 0;
    const isWishlisted = selectedProductId ? isInWishlist(selectedProductId) : false;
    const activePrice = selectedProduct ? getCalculatedVariantPrice(selectedProduct, selectedVariant) : 0;
    const activeOriginalPrice = selectedProduct ? getCalculatedVariantOriginalPrice(selectedProduct, selectedVariant) : 0;
    const hasDiscount = activeOriginalPrice > activePrice;

    useEffect(() => {
        if (isOpen) {
            controls.start("visible");
            document.body.style.overflow = "hidden"; // Prevent background scroll
        } else {
            controls.start("hidden");
            document.body.style.overflow = "";
            document.body.style.touchAction = "";
            document.documentElement.style.overflow = "";
            setIsExpanded(false);
        }

        // Cleanup function to ensure scroll is restored if component unmounts
        return () => {
            document.body.style.overflow = "";
            document.body.style.touchAction = "";
            document.documentElement.style.overflow = "";
        };
    }, [isOpen, controls]);

    const handleDragEnd = (event, info) => {
        const offset = info.offset.y;
        const velocity = info.velocity.y;

        if (offset > 150 || velocity > 200) {
            // Dragged down significantly -> Close
            closeProduct();
        } else if (offset < -20 || velocity < -200) {
            // Dragged up -> Expand
            setIsExpanded(true);
        } else {
            // Snap back to current state (expanded or initial)
        }
    };

    const toggleWishlist = (e) => {
        e.stopPropagation();
        toggleWishlistGlobal(selectedProduct);
        showToast(
            isWishlisted ? `${selectedProduct.name} removed from wishlist` : `${selectedProduct.name} added to wishlist`,
            isWishlisted ? 'info' : 'success'
        );
    };

    const canBuySelected = selectedProduct
        ? (selectedVariant ? isVariantBuyable(selectedProduct, selectedVariant) : isProductBuyable(selectedProduct))
        : false;

    const handleAddToCart = () => {
        if (!selectedProductId || !canBuySelected) return;
        addToCart({
            ...selectedProduct,
            id: selectedProductId,
            _id: selectedProductId,
            variantSku: variantKey,
        });
        showToast(`${selectedProduct.name} added to cart`, 'success');
    };

    const handleIncrement = () =>
        updateQuantity(selectedProductId, 1, variantKey);

    const handleDecrement = () => {
        if (quantity <= 1) {
            removeFromCart(selectedProductId, variantKey);
        } else {
            updateQuantity(selectedProductId, -1, variantKey);
        }
    };

    // Scroll handler to expand on scroll
    const handleScroll = (e) => {
        if (!isExpanded && e.currentTarget.scrollTop > 5) {
            setIsExpanded(true);
        }
    };

    // Wheel handler for expansion
    const handleWheel = (e) => {
        if (!isExpanded && e.deltaY > 0) {
            setIsExpanded(true);
            e.stopPropagation();
        } else if (isExpanded) {
            // Allow normal scroll but stop propagation to background
            e.stopPropagation();
        }
    };

    if (!selectedProduct) return null;

    const cleanDesc = cleanDescription(selectedProduct?.description);
    const displayDescription = cleanDesc || selectedProduct?.description || "Fresh and premium quality cuts prepared with 100% halal and safety standards.";
    const isHtmlDesc = Boolean(typeof displayDescription === 'string' && /<[a-z][\s\S]*>/i.test(displayDescription));

    const AccordionItem = ({ title, children, id, icon }) => {
        const isOpen = expandedSections.includes(id);
        return (
            <div className="border-b border-slate-100 last:border-0">
                <button
                    onClick={() => toggleSection(id)}
                    className="w-full py-4 flex items-center justify-between transition-all hover:bg-slate-50/50 rounded-lg group px-2"
                >
                    <div className="flex items-center gap-3">
                        <div className={cn(
                            "w-8 h-8 rounded-lg flex items-center justify-center transition-all",
                            isOpen ? "bg-brand-50 text-primary" : "bg-slate-50 text-slate-400 group-hover:bg-slate-100"
                        )}>
                            {icon}
                        </div>
                        <span className={cn(
                            "font-bold text-[13px] uppercase tracking-wider",
                            isOpen ? "text-[#1A1A1A]" : "text-slate-500"
                        )}>{title}</span>
                    </div>
                    <motion.div
                        animate={{ rotate: isOpen ? 180 : 0 }}
                        className={cn("transition-colors", isOpen ? "text-primary" : "text-slate-300")}
                    >
                        <ChevronDown size={18} strokeWidth={3} />
                    </motion.div>
                </button>
                <AnimatePresence initial={false}>
                    {isOpen && (
                        <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.3, ease: "easeInOut" }}
                            className="overflow-hidden"
                        >
                            <div className="pt-2 pb-6 px-2">
                                {children}
                            </div>
                        </motion.div>
                    )}
                </AnimatePresence>
            </div>
        );
    };

    return (
        <AnimatePresence>
            {isOpen && (
                <>
                    {/* Backdrop - sits above header */}
                    <motion.div
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={closeProduct}
                        className={cn("fixed inset-0 z-[220]", isMobileDetail ? "bg-white" : "bg-black/60 backdrop-blur-sm")}
                    />

                    {/* ============================================================ */}
                    {/* DESKTOP LAYOUT: Wide 2-column modal (hidden on mobile) */}
                    {/* ============================================================ */}
                    <motion.div
                        initial={{ opacity: 0, scale: 0.96, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.96, y: 30 }}
                        transition={{ type: 'spring', damping: 28, stiffness: 380 }}
                        data-lenis-prevent
                        data-lenis-prevent-wheel
                        data-lenis-prevent-touch
                        onWheel={(e) => {
                            e.stopPropagation();
                            if (desktopRightScrollRef.current && !desktopRightScrollRef.current.contains(e.target)) {
                                desktopRightScrollRef.current.scrollTop += e.deltaY;
                            }
                        }}
                        className={cn(isMobileDetail ? "hidden" : "flex", "fixed z-[230] top-[72px] bottom-[16px] left-[3%] right-[3%] lg:left-[6%] lg:right-[6%] xl:left-[12%] xl:right-[12%] max-h-[calc(100vh-88px)] bg-white rounded-3xl shadow-[0_40px_100px_rgba(0,0,0,0.25)] overflow-hidden touch-pan-y pointer-events-auto")}
                    >
                        {/* Parent flex container that holds both sides together */}
                        <div className="flex w-full h-full min-h-0 overflow-hidden" data-lenis-prevent data-lenis-prevent-wheel data-lenis-prevent-touch>
                                {/* Left: Image Gallery — sticky h-full with wheel scroll forwarding */}
                                <div 
                                    data-lenis-prevent
                                    data-lenis-prevent-wheel
                                    data-lenis-prevent-touch
                                    onWheel={(e) => {
                                        e.stopPropagation();
                                        if (desktopRightScrollRef.current) {
                                            desktopRightScrollRef.current.scrollTop += e.deltaY;
                                        }
                                    }}
                                    className="relative w-[42%] lg:w-[44%] flex-shrink-0 flex flex-col h-full min-h-0 overflow-hidden" 
                                    style={{ background: 'linear-gradient(145deg, #f9fafb 0%, #f1f8f2 50%, #fafbfc 100%)' }}
                                >
                                    {/* Top bar with back + wishlist */}
                                    <div className="absolute top-0 left-0 right-0 flex items-center justify-between p-5 z-20">
                                        <motion.button
                                            whileHover={{ scale: 1.05 }}
                                            whileTap={{ scale: 0.9 }}
                                            onClick={closeProduct}
                                            className="w-10 h-10 bg-white/95 backdrop-blur-md rounded-xl shadow-md shadow-black/5 flex items-center justify-center hover:shadow-lg transition-all border border-gray-100/80"
                                        >
                                            <ArrowLeft size={18} className="text-gray-700" strokeWidth={2.5} />
                                        </motion.button>

                                        {/* Discount Badge (center) */}
                                        {(selectedProduct.originalPrice > selectedProduct.price) && (
                                            <motion.div
                                                initial={{ scale: 0, rotate: -10 }}
                                                animate={{ scale: 1, rotate: 0 }}
                                                transition={{ type: 'spring', delay: 0.2 }}
                                                className="bg-gradient-to-r from-primary to-[var(--brand-400)] text-white text-[10px] font-[800] px-3 py-1.5 rounded-xl uppercase tracking-wider shadow-md shadow-brand-200/40"
                                            >
                                                {Math.round(((selectedProduct.originalPrice - selectedProduct.price) / selectedProduct.originalPrice) * 100)}% OFF
                                            </motion.div>
                                        )}

                                        <motion.button
                                            whileHover={{ scale: 1.05 }}
                                            whileTap={{ scale: 0.9 }}
                                            onClick={toggleWishlist}
                                            className={cn(
                                                "w-10 h-10 backdrop-blur-md rounded-xl shadow-md shadow-black/5 flex items-center justify-center hover:shadow-lg transition-all border",
                                                isWishlisted ? "bg-red-50/95 border-red-100" : "bg-white/95 border-gray-100/80"
                                            )}
                                        >
                                            <Heart size={18} className={cn(
                                                "transition-all",
                                                isWishlisted ? 'text-red-500 fill-red-500' : 'text-gray-400 hover:text-red-400'
                                            )} />
                                        </motion.button>
                                    </div>

                                    {/* Main content area: vertical thumbnails + main image */}
                                    <div className="flex-1 flex mt-[64px] mb-3 overflow-hidden">
                                        {/* Vertical thumbnail strip (left side) */}
                                        {allImages.length > 1 && (
                                            <div className="flex flex-col gap-2 px-3 py-2 overflow-y-auto no-scrollbar">
                                                {allImages.slice(0, 5).map((img, i) => (
                                                    <motion.button
                                                        key={i}
                                                        whileHover={{ scale: 1.08 }}
                                                        whileTap={{ scale: 0.95 }}
                                                        onClick={() => setActiveImageIndex(i)}
                                                        className={cn(
                                                            'w-[52px] h-[52px] lg:w-14 lg:h-14 rounded-xl overflow-hidden flex-shrink-0 transition-all duration-300 border-2',
                                                            i === activeImageIndex
                                                                ? 'border-primary shadow-lg shadow-brand-100/60 ring-2 ring-brand-100 bg-white'
                                                                : 'border-gray-200/60 opacity-50 hover:opacity-90 bg-white/60'
                                                        )}
                                                    >
                                                        <img src={applyCloudinaryTransform(img, "f_auto,q_auto:best,w_160,dpr_auto")} alt="" loading="lazy" className="w-full h-full object-contain p-1.5" />
                                                    </motion.button>
                                                ))}
                                            </div>
                                        )}

                                        {/* Main image viewer */}
                                        <div className="flex-1 flex items-center justify-center p-6 lg:p-8 relative min-h-[350px]">
                                            <AnimatePresence mode="wait">
                                                <motion.img
                                                    key={activeImageIndex}
                                                    initial={{ scale: 0.93, opacity: 0 }}
                                                    animate={{ scale: 1, opacity: 1 }}
                                                    exit={{ scale: 0.93, opacity: 0 }}
                                                    transition={{ duration: 0.15 }}
                                                    src={applyCloudinaryTransform(allImages[activeImageIndex], "f_auto,q_auto:best,w_1200,dpr_auto")}
                                                    alt={`${selectedProduct.name} ${activeImageIndex + 1}`}
                                                    className="w-full h-full object-contain mix-blend-multiply drop-shadow-2xl hover:scale-[1.03] transition-transform duration-500 absolute inset-0 m-auto p-12"
                                                />
                                            </AnimatePresence>
                                        </div>
                                    </div>

                                    {/* Carousel dot indicators */}
                                    {allImages.length > 1 && (
                                        <div className="flex justify-center gap-2 pb-5">
                                            {allImages.map((_, i) => (
                                                <button
                                                    key={i}
                                                    onClick={() => setActiveImageIndex(i)}
                                                    className={cn(
                                                        'rounded-full transition-all duration-400',
                                                        i === activeImageIndex ? 'w-8 h-2 bg-primary' : 'w-2 h-2 bg-gray-300/60 hover:bg-gray-400'
                                                    )}
                                                />
                                            ))}
                                        </div>
                                    )}
                                </div>

                                {/* Right: Product Info (scrollable naturally) */}
                                <div 
                                    ref={desktopRightScrollRef}
                                    data-lenis-prevent
                                    data-lenis-prevent-wheel
                                    data-lenis-prevent-touch
                                    onWheel={(e) => {
                                        e.stopPropagation();
                                    }}
                                    className="flex-1 flex flex-col bg-white h-full min-h-0 overflow-y-auto overscroll-contain touch-pan-y pointer-events-auto select-text"
                                    style={{
                                        WebkitOverflowScrolling: 'touch',
                                        scrollbarWidth: 'thin',
                                        scrollbarColor: '#94A3B8 #F1F5F9',
                                    }}
                                >
                                    <div className="px-7 py-6 lg:px-8 lg:py-7 space-y-4 pb-24">

                                        {/* Top badges row */}
                                        <div className="flex items-center gap-2 flex-wrap">
                                            <motion.div
                                                initial={{ opacity: 0, x: -10 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: 0.1 }}
                                                className="inline-flex items-center gap-1.5 bg-[#ecfeff] border border-brand-200/50 text-primary px-3 py-1.5 rounded-lg text-[10px] font-[700] uppercase tracking-wider"
                                            >
                                                <Clock size={12} strokeWidth={2.5} className="text-primary" />
                                                {servingOutlet?.etaLabel || selectedProduct.deliveryTime || '8-15 MINS'}
                                            </motion.div>
                                            {selectedProduct.originalPrice > selectedProduct.price && (
                                                <motion.div
                                                    initial={{ opacity: 0, x: -10 }}
                                                    animate={{ opacity: 1, x: 0 }}
                                                    transition={{ delay: 0.15 }}
                                                    className="text-[10px] font-[700] text-primary bg-brand-50 px-3 py-1.5 rounded-lg border border-brand-200/50 uppercase tracking-wider"
                                                >
                                                    💰 Save ₹{selectedProduct.originalPrice - selectedProduct.price}
                                                </motion.div>
                                            )}
                                            <motion.div
                                                initial={{ opacity: 0, x: -10 }}
                                                animate={{ opacity: 1, x: 0 }}
                                                transition={{ delay: 0.2 }}
                                                className="flex items-center gap-1 px-2.5 py-1.5 bg-orange-50 text-orange-600 rounded-lg text-[10px] font-[700] border border-orange-100/50"
                                            >
                                                <Star size={10} fill="currentColor" />
                                                {reviews.length > 0 ? (reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length).toFixed(1) : '4.8'}
                                                <span className="text-orange-400 font-medium">({reviews.length > 0 ? reviews.length : '120+'})</span>
                                            </motion.div>
                                        </div>

                                        {/* Product Name */}
                                        <motion.div
                                            initial={{ opacity: 0, y: 10 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            transition={{ delay: 0.15 }}
                                        >
                                            <h1 className="text-[19px] lg:text-[22px] font-black text-[#111827] leading-[1.2] tracking-tight mb-1">
                                                {cleanProductName(selectedProduct.name)}
                                            </h1>
                                            {selectedProduct.weight && (
                                                <span className="text-[12px] bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-md uppercase tracking-wider inline-block mb-1.5">{selectedProduct.weight}</span>
                                            )}
                                            <ServingOutletStrip compact className="mt-1.5" />
                                        </motion.div>

                                        {/* Price + Add-to-Cart Card */}
                                        <motion.div
                                            initial={{ opacity: 0, y: 12 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            transition={{ delay: 0.2 }}
                                            className="relative overflow-hidden rounded-[20px] border border-brand-200/60 shadow-sm"
                                            style={{ background: 'linear-gradient(135deg, #f4fcfe 0%, #eefbfb 100%)' }}
                                        >
                                            {/* Decorative subtle patterns */}
                                            <div className="absolute top-0 right-0 w-32 h-32 bg-brand-500/5 rounded-full blur-3xl" />
                                            <div className="absolute bottom-0 left-0 w-24 h-24 bg-brand-500/5 rounded-full blur-2xl" />

                                            <div className="relative flex items-center justify-between py-4 px-5">
                                                <div className="flex flex-col gap-1">
                                                    <div className="flex items-baseline gap-2">
                                                        <span className="text-[28px] lg:text-[32px] font-[800] text-primary tracking-tight leading-none">
                                                            ₹{activePrice * (quantity || 1)}
                                                        </span>
                                                        {hasDiscount && (
                                                            <span className="text-[14px] text-gray-400 line-through font-[600]">₹{activeOriginalPrice * (quantity || 1)}</span>
                                                        )}
                                                    </div>
                                                    {hasDiscount && (
                                                        <span className="inline-flex w-fit items-center text-[10px] font-[800] text-red-600 bg-red-50 border border-red-100 px-2 py-0.5 rounded-md uppercase tracking-wide">
                                                            {Math.round(((activeOriginalPrice - activePrice) / activeOriginalPrice) * 100)}% off
                                                        </span>
                                                    )}
                                                </div>
                                                <div>
                                                    {!canBuySelected ? (
                                                        <button
                                                            type="button"
                                                            disabled
                                                            className="h-12 px-6 rounded-xl font-extrabold text-[12px] uppercase tracking-widest bg-slate-100 text-slate-500 border border-slate-200 cursor-not-allowed"
                                                        >
                                                            {ARRIVING_SHORTLY}
                                                        </button>
                                                    ) : quantity > 0 ? (
                                                        <div className="flex items-center gap-1 bg-white border border-brand-200 rounded-xl p-1 shadow-sm">
                                                            <motion.button whileTap={{ scale: 0.85 }} onClick={handleDecrement} className="w-9 h-9 bg-brand-50 rounded-lg flex items-center justify-center text-brand-700 hover:bg-brand-100 transition-colors">
                                                                <Minus size={16} strokeWidth={2.5} />
                                                            </motion.button>
                                                            <span className="font-[800] text-base text-gray-800 w-8 text-center">{quantity}</span>
                                                            <motion.button whileTap={{ scale: 0.85 }} onClick={handleIncrement} style={{ backgroundColor: "#FDCE04" }} className="w-9 h-9 rounded-lg flex items-center justify-center text-[#1A1A1A] hover:bg-[#E5B800] transition-colors shadow-sm font-bold">
                                                                <Plus size={16} strokeWidth={2.5} />
                                                            </motion.button>
                                                        </div>
                                                    ) : (
                                                    <motion.button
                                                        whileHover={{ scale: 1.02, y: -2 }}
                                                        whileTap={{ scale: 0.98 }}
                                                        onClick={handleAddToCart}
                                                        style={{ backgroundColor: "#FDCE04" }}
                                                        className="text-[#1A1A1A] h-12 px-8 rounded-xl font-extrabold text-[13px] flex items-center gap-2 shadow-md hover:bg-[#E5B800] transition-all uppercase tracking-widest border border-amber-300/40 cursor-pointer"
                                                    >
                                                        <ShoppingBag size={16} strokeWidth={3} />
                                                        Add to Cart
                                                    </motion.button>
                                                    )}
                                                </div>
                                            </div>
                                        </motion.div>

                                        {/* Buy More Save More Volume Pricing */}
                                        {(() => {
                                            const tiers = Array.isArray(selectedVariant?.tieredPricing) && selectedVariant.tieredPricing.length > 0
                                                ? selectedVariant.tieredPricing
                                                : (Array.isArray(selectedProduct.tieredPricing) ? selectedProduct.tieredPricing : []);
                                            if (!tiers.length) return null;
                                            return (
                                                <div className="bg-amber-50/70 border border-amber-200/80 rounded-2xl p-3 space-y-2">
                                                    <span className="text-amber-900 text-[11px] font-black uppercase tracking-wider block">
                                                        ⚡ Buy More, Save More (Volume Pricing)
                                                    </span>
                                                    <div className="grid grid-cols-2 gap-2">
                                                        {tiers.map((t, idx) => {
                                                            const effectiveUnit = Number(t.fixedUnitPrice) > 0
                                                                ? Number(t.fixedUnitPrice)
                                                                : Math.round(activePrice * (1 - (Number(t.discountPercentage) || 0) / 100));
                                                            return (
                                                                <div key={idx} className="bg-white rounded-xl p-2 border border-amber-200 text-center shadow-xs">
                                                                    <p className="text-[11px] font-black text-slate-800">Buy {t.minQty}+ units</p>
                                                                    <p className="text-xs font-black text-primary">₹{effectiveUnit} <span className="text-[9px] font-normal text-slate-400">/unit</span></p>
                                                                    {Number(t.discountPercentage) > 0 && (
                                                                        <span className="inline-block bg-emerald-100 text-emerald-800 text-[9px] font-bold px-1.5 py-0.2 rounded-full">
                                                                            Save {t.discountPercentage}%
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            );
                                        })()}

                                        {/* View Cart */}
                                        {cartCount > 0 && (
                                            <motion.div
                                                initial={{ opacity: 0, scale: 0.98 }}
                                                animate={{ opacity: 1, scale: 1 }}
                                                className="flex justify-center -mt-1"
                                            >
                                                <Link
                                                    to="/cart"
                                                    onClick={closeProduct}
                                                    className="w-[80%] bg-gradient-to-r from-primary to-[var(--brand-500)] text-white h-[40px] rounded-xl flex items-center justify-between px-4 shadow-md shadow-brand-200/40 hover:shadow-lg hover:-translate-y-0.5 transition-all active:scale-[0.98]"
                                                >
                                                    <div className="flex items-center gap-2">
                                                        <ShoppingBag size={14} strokeWidth={2.0} />
                                                        <span className="text-[12px] font-[700] uppercase tracking-wider">View Cart</span>
                                                    </div>
                                                    <div className="flex items-center justify-center gap-1.5 bg-white/10 px-2 py-1 rounded-lg">
                                                        <span className="text-[13px] font-[800] tracking-tight">₹{cart.reduce((total, item) => {
                                                            const mrp = Number(item.price || 0);
                                                            const sale = Number(item.salePrice || 0);
                                                            const unit = sale > 0 && sale < mrp ? sale : mrp;
                                                            return total + (unit * Number(item.quantity || 0));
                                                        }, 0)}</span>
                                                        <ChevronRight size={14} strokeWidth={2.5} />
                                                    </div>
                                                </Link>
                                            </motion.div>
                                        )}

                                        {/* Variants */}
                                        {selectedProduct.variants && selectedProduct.variants.length > 0 && (
                                            <motion.div
                                                initial={{ opacity: 0 }}
                                                animate={{ opacity: 1 }}
                                                transition={{ delay: 0.25 }}
                                                className="bg-gray-50/60 rounded-xl p-3 border border-gray-100/70"
                                            >
                                                <h4 className="text-[10px] font-black text-gray-400 uppercase tracking-[0.2em] mb-2.5">Select Variant</h4>
                                                <div className="flex gap-3 flex-wrap">
                                                    {selectedProduct.variants.map((v, idx) => (
                                                        <motion.button
                                                            key={idx}
                                                            whileHover={{ scale: 1.03 }}
                                                            whileTap={{ scale: 0.97 }}
                                                            onClick={() => isVariantBuyable(selectedProduct, v) && setSelectedVariant(v)}
                                                            disabled={!isVariantBuyable(selectedProduct, v)}
                                                            title={isVariantBuyable(selectedProduct, v) ? undefined : 'Currently unavailable'}
                                                            className={cn(
                                                                'px-4 py-2 font-[600] rounded-lg text-[13px] transition-all border-2',
                                                                !isVariantBuyable(selectedProduct, v)
                                                                    ? 'bg-gray-100 border-gray-200 text-gray-400 line-through cursor-not-allowed opacity-70'
                                                                    : selectedVariant?.sku === v.sku
                                                                    ? 'bg-brand-50 border-primary text-primary shadow-md shadow-brand-100/50'
                                                                    : 'bg-white border-gray-200 text-gray-600 hover:border-gray-300 hover:shadow-sm'
                                                            )}
                                                        >
                                                            {v.name}
                                                        </motion.button>
                                                    ))}
                                                </div>
                                            </motion.div>
                                        )}

                                        {/* Product Information Accordion (Desktop) */}
                                        <div className="mt-6 border-t border-slate-100 pt-2">
                                            {/* Description */}
                                            <AccordionItem 
                                                id="description" 
                                                title="Product Description" 
                                                icon={<FileText size={16} />}
                                            >
                                                {isHtmlDesc ? (
                                                    <div
                                                        className="text-[13px] text-slate-600 font-medium leading-relaxed whitespace-pre-line"
                                                        dangerouslySetInnerHTML={{ __html: displayDescription }}
                                                    />
                                                ) : (
                                                    <div className="text-[13px] text-slate-600 font-medium leading-relaxed whitespace-pre-line">
                                                        {displayDescription}
                                                    </div>
                                                )}
                                            </AccordionItem>

                                            {/* Product Details */}
                                            <AccordionItem 
                                                id="details" 
                                                title="Product Details" 
                                                icon={<Search size={16} />}
                                            >
                                                <div className="grid grid-cols-2 gap-3 mt-1">
                                                    {[
                                                        { label: 'Shelf Life', value: '48 Hours', emoji: '📅' },
                                                        { label: 'Country of Origin', value: 'India', emoji: '🇮🇳' },
                                                        { label: 'FSSAI License', value: '1001234567890', emoji: '🛡️' },
                                                        { label: 'Customer Care', value: supportEmail, emoji: '📧' }
                                                    ].map((d) => (
                                                        <div key={d.label} className="bg-slate-50 p-2.5 rounded-xl border border-slate-100 group hover:bg-white hover:shadow-sm transition-all">
                                                            <span className="text-[10px] text-slate-400 block mb-0.5 font-bold uppercase tracking-wider">{d.label}</span>
                                                            <span className="font-black text-slate-800 text-[12px]">{d.value}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            </AccordionItem>

                                            {/* Customer Reviews */}
                                            <AccordionItem 
                                                id="reviews" 
                                                title={`Customer Reviews (${reviews.length > 0 ? reviews.length : '120+'})`}
                                                icon={<Star size={16} />}
                                            >
                                                <div className="space-y-6 mt-2">
                                                    <div className="flex items-center justify-between mb-4">
                                                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-brand-50 text-primary rounded-xl text-xs font-black border border-brand-100">
                                                            <Star size={14} fill="currentColor" />
                                                            {reviews.length > 0 ? (reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length).toFixed(1) : '4.8'}
                                                        </div>
                                                    </div>

                                                    {/* Review Form */}
                                                    <div className="bg-slate-50 p-4 rounded-2xl border border-slate-100 mb-6">
                                                        <h4 className="font-black text-slate-800 text-xs mb-3 flex items-center gap-2">
                                                            <MessageSquare size={13} className="text-primary" />
                                                            Rate this product
                                                        </h4>
                                                        <form onSubmit={handleReviewSubmit} className="space-y-3">
                                                            <div className="flex gap-1.5">
                                                                {[1, 2, 3, 4, 5].map((s) => (
                                                                    <motion.button
                                                                        key={s}
                                                                        type="button"
                                                                        whileHover={{ scale: 1.1 }}
                                                                        whileTap={{ scale: 0.9 }}
                                                                        onClick={() => setNewReview({ ...newReview, rating: s })}
                                                                        className={cn(
                                                                            'h-9 w-9 rounded-xl flex items-center justify-center transition-all shadow-sm',
                                                                            newReview.rating >= s ? 'bg-brand-50 text-primary border border-brand-100' : 'bg-white text-slate-300 border border-slate-100'
                                                                        )}
                                                                    >
                                                                        <Star size={15} className={cn(newReview.rating >= s && 'fill-current')} />
                                                                    </motion.button>
                                                                ))}
                                                            </div>
                                                            <textarea value={newReview.comment} onChange={(e) => setNewReview({ ...newReview, comment: e.target.value })} placeholder="Share your experience..." className="w-full bg-white border border-slate-100 rounded-xl p-3 text-xs font-medium min-h-[80px] outline-none focus:border-primary transition-all resize-none shadow-sm" />
                                                            <Button type="submit" disabled={isSubmittingReview} className="w-full h-10 bg-primary hover:opacity-90 text-white font-black rounded-xl text-[11px] uppercase tracking-[0.1em] transition-all shadow-lg shadow-brand-100">
                                                                {isSubmittingReview ? 'Submitting...' : 'Post Review'}
                                                                </Button>
                                                        </form>
                                                    </div>

                                                    {/* Reviews List */}
                                                    <div className="space-y-3">
                                                        {reviewLoading ? (
                                                            <div className="flex justify-center py-6"><Loader2 className="animate-spin text-primary" size={20} /></div>
                                                        ) : reviews.length > 0 ? (
                                                            reviews.map((r, rIdx) => (
                                                                <div key={r._id} className="p-4 rounded-xl border border-slate-100 bg-white hover:shadow-md hover:translate-x-1 transition-all group">
                                                                    <div className="flex justify-between items-start mb-2">
                                                                        <div className="flex items-center gap-2">
                                                                            <div className="h-8 w-8 rounded-full bg-brand-50 flex items-center justify-center text-[11px] font-black text-primary border border-brand-100">{r.userId?.name?.[0] || 'A'}</div>
                                                                            <div>
                                                                                <p className="text-[12px] font-black text-slate-800">{r.userId?.name || 'Anonymous'}</p>
                                                                                <div className="flex gap-0.5">{[...Array(5)].map((_, i) => <Star key={i} size={9} className={cn(i < r.rating ? 'text-primary fill-primary' : 'text-slate-200')} />)}</div>
                                                                            </div>
                                                                        </div>
                                                                        <span className="text-[10px] font-bold text-slate-400">{new Date(r.createdAt).toLocaleDateString()}</span>
                                                                    </div>
                                                                    <p className="text-[12px] text-slate-600 font-medium leading-relaxed pl-10">{r.comment}</p>
                                                                </div>
                                                            ))
                                                        ) : (
                                                            <div className="py-10 text-center bg-slate-50/50 rounded-2xl border border-dashed border-slate-200">
                                                                <MessageSquare size={20} className="text-slate-300 mx-auto mb-2" />
                                                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">No reviews yet — be the first!</p>
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            </AccordionItem>
                                        </div>

                                        {/* Bottom spacer */}
                                        <div className="h-16" />
                                    </div>
                                </div>
                            </div>
                    </motion.div>

                    {/* ============================================================ */}
                    {/* MOBILE LAYOUT: Bottom sheet (hidden on desktop md+) */}
                    {/* ============================================================ */}
                    <motion.div
                        data-lenis-prevent
                        data-lenis-prevent-wheel
                        data-lenis-prevent-touch
                        initial={{ opacity: 0, y: 24 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: 24, transition: { duration: 0.18, ease: "easeIn" } }}
                        transition={{ duration: 0.22, ease: [0.25, 0.1, 0.25, 1] }}
                        className={cn(isMobileDetail ? "flex" : "hidden", "fixed inset-0 z-[230] bg-white shadow-2xl overflow-hidden flex-col")}
                        style={{ willChange: "transform", backfaceVisibility: "hidden" }}
                    >
                        {/* Drag Handle (Visible only when not fully expanded) */}
                        {!isExpanded && (
                            <div className="absolute top-0 left-0 right-0 h-8 flex justify-center items-center z-50 pointer-events-none">
                                <div className="w-12 h-1.5 bg-gray-300 rounded-full" />
                            </div>
                        )}

                        {/* Header Actions (Absolute & Sticky) */}
                        <div className="absolute top-0 left-0 right-0 p-4 flex justify-between items-center z-40 pointer-events-none">
                            <motion.button
                                onClick={closeProduct}
                                whileTap={{ scale: 0.9 }}
                                className="w-10 h-10 bg-white shadow-lg rounded-full flex items-center justify-center border border-gray-100 pointer-events-auto"
                            >
                                <ArrowLeft size={24} className="text-primary" strokeWidth={3} />
                            </motion.button>
                            <div className="flex gap-3 pointer-events-auto invisible">
                                {/* Hidden as per request to simplify the view */}
                            </div>
                        </div>

                        {/* Scrollable Content */}
                        <div
                            data-lenis-prevent
                            data-lenis-prevent-wheel
                            data-lenis-prevent-touch
                            className={cn(
                                "flex-1 overflow-x-hidden no-scrollbar pb-24 bg-white",
                                isExpanded ? "overflow-y-auto" : "overflow-y-hidden"
                            )}
                            onScroll={handleScroll}
                            onWheel={handleWheel}
                        >
                            {/* Product Image Carousel */}
                            <div className="relative w-full bg-gradient-to-b from-[#F5F7F8] to-white pt-0 pb-4 h-[52vh] min-h-[320px] max-h-[560px]">
                                <div
                                    ref={scrollRef}
                                    className="flex overflow-x-auto snap-x snap-mandatory no-scrollbar h-full w-full"
                                    onScroll={(e) => {
                                        const index = Math.round(e.currentTarget.scrollLeft / e.currentTarget.offsetWidth);
                                        setActiveImageIndex(index);
                                    }}
                                >
                                    {allImages.map((img, i) => (
                                        <div key={i} className="flex-shrink-0 w-full h-full snap-center flex items-center justify-center px-0 sm:px-4">
                                            <img
                                                src={applyCloudinaryTransform(img)}
                                                decoding="async"
                                                fetchpriority={i === 0 ? "high" : "auto"}
                                                alt={`${selectedProduct.name} ${i + 1}`}
                                                className="w-full h-full object-contain mix-blend-multiply drop-shadow-xl"
                                                style={{ objectPosition: 'center calc(50% - 40px)' }}
                                            />
                                        </div>
                                    ))}
                                </div>

                                {/* Carousel Dots */}
                                {allImages.length > 1 && (
                                    <div className="absolute bottom-4 left-0 right-0 flex justify-center gap-1.5 z-10">
                                        {allImages.map((_, i) => (
                                            <div
                                                key={i}
                                                className={cn(
                                                    "h-1.5 rounded-full transition-all duration-300",
                                                    i === activeImageIndex ? "w-6 bg-primary" : "w-1.5 bg-gray-300"
                                                )}
                                            />
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Product Info Container */}
                            <div className="px-5 pt-2 pb-6">
                                {/* Delivery Time Badge */}
                                <div className="inline-flex items-center gap-1.5 bg-[#F0FDF4] border border-brand-100 text-primary px-2.5 py-1 rounded-lg text-[10px] font-black uppercase mb-3">
                                    <Clock size={12} strokeWidth={3} />
                                    {servingOutlet?.etaLabel || selectedProduct.deliveryTime || "8 Mins"}
                                </div>

                                <h2 className="text-xl font-black text-[#1A1A1A] leading-tight mb-1">
                                    {cleanProductName(selectedProduct.name)}
                                </h2>
                                {selectedProduct.weight && (
                                    <span className="text-[11px] bg-slate-100 text-slate-700 font-bold px-2 py-0.5 rounded-md uppercase tracking-wider inline-block mb-1.5">
                                        {selectedProduct.weight}
                                    </span>
                                )}
                                <ServingOutletStrip compact className="mt-2" />

                                {/* Variants Selection (Mobile) - skeleton while full details load */}
                                {detailsLoading && !(selectedProduct.variants && selectedProduct.variants.length > 0) && (
                                    <div className="mt-4 mb-2">
                                        <div className="h-3 w-24 bg-slate-100 rounded mb-3 animate-pulse" />
                                        <div className="flex gap-2">
                                            {[0, 1, 2, 3].map((k) => (
                                                <div key={k} className="h-10 w-[72px] bg-slate-100 rounded-xl animate-pulse" />
                                            ))}
                                        </div>
                                    </div>
                                )}
                                {selectedProduct.variants && selectedProduct.variants.length > 0 && (
                                    <div className="mt-4 mb-2">
                                        <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-3">Select Variant</h4>
                                        <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar">
                                            {selectedProduct.variants.map((v, idx) => (
                                                <motion.button
                                                    key={idx}
                                                    whileTap={{ scale: 0.95 }}
                                                    onClick={() => isVariantBuyable(selectedProduct, v) && setSelectedVariant(v)}
                                                    disabled={!isVariantBuyable(selectedProduct, v)}
                                                    className={cn(
                                                        "flex-shrink-0 px-5 py-2.5 font-bold rounded-xl text-sm transition-all relative border-2",
                                                        !isVariantBuyable(selectedProduct, v)
                                                            ? "bg-gray-100 border-gray-200 text-gray-400 line-through cursor-not-allowed opacity-70"
                                                            : selectedVariant?.sku === v.sku
                                                            ? "bg-[#ecfeff] border-primary text-primary shadow-sm shadow-brand-100"
                                                            : "bg-slate-50 border-slate-100 text-slate-500"
                                                    )}
                                                >
                                                    {v.name}
                                                    {selectedVariant?.sku === v.sku && (
                                                        <div className="absolute top-0 right-0 w-3 h-3 bg-primary rounded-bl-lg" />
                                                    )}
                                                </motion.button>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {/* Product Information Accordion (Mobile) */}
                                <div className="mt-4 border-t border-slate-100">
                                    {/* Description */}
                                    <AccordionItem 
                                        id="description" 
                                        title="Product Description" 
                                        icon={<FileText size={18} strokeWidth={2.5} />}
                                    >
                                        {isHtmlDesc ? (
                                            <div
                                                className="text-sm text-slate-600 font-medium leading-relaxed whitespace-pre-line"
                                                dangerouslySetInnerHTML={{ __html: displayDescription }}
                                            />
                                        ) : (
                                            <div className="text-sm text-slate-600 font-medium leading-relaxed whitespace-pre-line">
                                                {displayDescription}
                                            </div>
                                        )}
                                    </AccordionItem>

                                    {/* Product Details */}
                                    <AccordionItem 
                                        id="details" 
                                        title="Product Details" 
                                        icon={<Search size={18} strokeWidth={2.5} />}
                                    >
                                        <div className="grid grid-cols-2 gap-3 mt-1">
                                            {[
                                                { label: 'Shelf Life', value: '48 Hours' },
                                                { label: 'Country of Origin', value: 'India' },
                                                { label: 'FSSAI License', value: '1001234567890' },
                                                { label: 'Customer Care', value: supportEmail }
                                            ].map((d) => (
                                                <div key={d.label} className="bg-slate-50 p-3 rounded-xl border border-slate-100">
                                                    <span className="text-gray-400 block mb-0.5 text-[10px] font-bold uppercase tracking-wider">{d.label}</span>
                                                    <span className="font-black text-slate-800 text-xs">{d.value}</span>
                                                </div>
                                            ))}
                                        </div>
                                    </AccordionItem>

                                    {/* Customer Reviews */}
                                    <AccordionItem 
                                        id="reviews" 
                                        title={`Customer Reviews (${reviews.length > 0 ? reviews.length : '120+'})`}
                                        icon={<Star size={18} strokeWidth={2.5} />}
                                    >
                                        <div className="space-y-6 mt-2">
                                            <div className="flex items-center justify-between mb-4">
                                                <div className="flex items-center gap-1.5 px-3 py-1.5 bg-brand-50 text-primary rounded-xl text-xs font-black border border-brand-100">
                                                    <Star size={16} fill="currentColor" />
                                                    {reviews.length > 0 ? (reviews.reduce((acc, r) => acc + r.rating, 0) / reviews.length).toFixed(1) : '4.8'}
                                                </div>
                                            </div>

                                            {/* Review Form */}
                                            <div className="bg-slate-50 p-5 rounded-3xl border border-slate-100 mb-6">
                                                <h4 className="font-black text-slate-800 text-sm mb-1">Rate this product</h4>
                                                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider mb-4">Reviews are moderated</p>
                                                <form onSubmit={handleReviewSubmit} className="space-y-4">
                                                    <div className="flex gap-2">
                                                        {[1, 2, 3, 4, 5].map((s) => (
                                                            <button
                                                                key={s}
                                                                type="button"
                                                                onClick={() => setNewReview({ ...newReview, rating: s })}
                                                                className={cn(
                                                                    "h-10 w-10 rounded-xl flex items-center justify-center transition-all shadow-sm",
                                                                    newReview.rating >= s ? "bg-brand-50 text-primary border border-brand-100" : "bg-white text-slate-300 border border-slate-100"
                                                                )}
                                                            >
                                                                <Star size={18} className={cn(newReview.rating >= s && "fill-current")} />
                                                            </button>
                                                        ))}
                                                    </div>
                                                    <textarea value={newReview.comment} onChange={(e) => setNewReview({ ...newReview, comment: e.target.value })} placeholder="Write your experience..." className="w-full bg-white border border-slate-100 rounded-2xl p-4 text-sm font-medium min-h-[100px] outline-none focus:border-primary transition-all resize-none shadow-sm" />
                                                    <Button type="submit" disabled={isSubmittingReview} className="w-full h-12 bg-primary hover:opacity-90 text-white font-black rounded-xl text-xs uppercase tracking-widest transition-all shadow-lg shadow-brand-100">
                                                        {isSubmittingReview ? "Submitting..." : "Post Review"}
                                                    </Button>
                                                </form>
                                            </div>

                                            {/* Reviews List */}
                                            <div className="space-y-4">
                                                {reviewLoading ? (
                                                    <div className="flex justify-center py-8"><Loader2 className="animate-spin text-primary" size={24} /></div>
                                                ) : reviews.length > 0 ? (
                                                    reviews.map((r, rIdx) => (
                                                        <div key={r._id} className="p-5 rounded-2xl border border-slate-100 bg-white hover:shadow-md transition-all">
                                                            <div className="flex justify-between items-start mb-2">
                                                                <div className="flex items-center gap-2">
                                                                    <div className="h-8 w-8 rounded-full bg-brand-50 flex items-center justify-center text-[10px] font-black text-primary border border-brand-100">{r.userId?.name?.[0] || 'A'}</div>
                                                                    <div>
                                                                        <p className="text-xs font-black text-slate-800">{r.userId?.name || 'Anonymous'}</p>
                                                                        <div className="flex gap-0.5">{[...Array(5)].map((_, i) => <Star key={i} size={10} className={cn(i < r.rating ? 'text-primary fill-primary' : 'text-slate-200')} />)}</div>
                                                                    </div>
                                                                </div>
                                                                <span className="text-[10px] font-bold text-slate-400">{new Date(r.createdAt).toLocaleDateString()}</span>
                                                            </div>
                                                            <p className="text-xs text-slate-600 font-medium leading-relaxed pl-10">{r.comment}</p>
                                                        </div>
                                                    ))
                                                ) : (
                                                    <div className="py-12 text-center bg-slate-50/50 rounded-3xl border border-dashed border-slate-200">
                                                        <MessageSquare size={24} className="text-slate-300 mx-auto mb-3" />
                                                        <p className="text-xs font-black text-slate-400 uppercase tracking-widest">No reviews yet — be the first!</p>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </AccordionItem>
                                </div>

                                <div className="h-24" /> {/* Bottom spacer for sticky bar */}
                            </div>
                        </div>

                        {/* Sticky Bottom Action Bar */}
                        <div className="absolute bottom-0 left-0 right-0 bg-white border-t border-gray-100 p-4 pb-6 shadow-[0_-10px_40px_rgba(0,0,0,0.05)] z-50">
                            <div className="flex flex-col gap-3">
                                <div className="flex items-center justify-between gap-4">
                                    <div className="flex flex-col min-w-[80px]">
                                        {hasDiscount && (
                                            <div className="flex items-center gap-2">
                                                <span className="text-sm font-medium text-gray-400 line-through decoration-gray-400/50">
                                                    ₹{activeOriginalPrice * (quantity || 1)}
                                                </span>
                                                <span className="bg-red-50 text-red-500 text-[10px] font-black px-1.5 py-0.5 rounded leading-none">
                                                    {Math.round(((activeOriginalPrice - activePrice) / activeOriginalPrice) * 100)}% OFF
                                                </span>
                                            </div>
                                        )}
                                        <div className="text-2xl font-black text-[#1A1A1A] leading-none mt-1">
                                            ₹{activePrice * (quantity || 1)}
                                        </div>
                                    </div>

                                    {!canBuySelected ? (
                                        <button
                                            type="button"
                                            disabled
                                            className="flex-1 h-[56px] rounded-2xl font-extrabold text-sm uppercase tracking-[0.05em] bg-slate-100 text-slate-500 border border-slate-200 cursor-not-allowed px-4"
                                        >
                                            {ARRIVING_SHORTLY}
                                        </button>
                                    ) : quantity > 0 ? (
                                        <div className="flex items-center gap-1 bg-slate-50 border-2 border-slate-100 rounded-2xl p-1.5 shadow-inner flex-1 justify-between max-w-[170px]">
                                            <motion.button
                                                whileTap={{ scale: 0.9 }}
                                                onClick={handleDecrement}
                                                className="w-10 h-10 bg-white rounded-xl flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-white shadow-sm border border-slate-100 transition-all"
                                            >
                                                <Minus size={18} strokeWidth={3.5} />
                                            </motion.button>
                                            <span className="font-black text-xl text-slate-800 w-8 text-center tabular-nums">{quantity}</span>
                                            <motion.button
                                                whileTap={{ scale: 0.9 }}
                                                onClick={handleIncrement}
                                                style={{ backgroundColor: "#FDCE04" }}
                                                className="w-10 h-10 rounded-xl flex items-center justify-center text-[#1A1A1A] shadow-sm transition-all border border-amber-300/40 active:scale-95 font-bold"
                                            >
                                                <Plus size={18} strokeWidth={3.5} />
                                            </motion.button>
                                        </div>
                                    ) : (
                                        <motion.button
                                            whileHover={{ scale: 1.02 }}
                                            whileTap={{ scale: 0.95 }}
                                            onClick={handleAddToCart}
                                            style={{ backgroundColor: "#FDCE04" }}
                                            className="flex-1 text-[#1A1A1A] h-[56px] rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 shadow-md hover:bg-[#E5B800] transition-all border border-amber-300/40 uppercase tracking-[0.05em] whitespace-nowrap px-4 cursor-pointer"
                                        >
                                            <ShoppingBag size={18} strokeWidth={3} />
                                            Add to Cart
                                        </motion.button>
                                    )}
                                </div>

                                {/* View Cart Button */}
                                {cartCount > 0 && (
                                    <motion.div
                                        initial={{ opacity: 0, scale: 0.95 }}
                                        animate={{ opacity: 1, scale: 1 }}
                                        className="mt-2"
                                    >
                                        <Link
                                            to="/cart"
                                            onClick={closeProduct}
                                            className="w-full bg-gradient-to-r from-primary to-[var(--brand-400)] text-white h-[64px] rounded-2xl flex items-center justify-between px-5 shadow-xl shadow-brand-200/50 hover:shadow-brand-300 transition-all active:scale-[0.98] border border-white/20 relative overflow-hidden group"
                                        >
                                            <div className="flex flex-col items-start leading-none">
                                                <span className="text-[13px] font-[1000] uppercase tracking-wide">View cart</span>
                                                <span className="text-[11px] font-bold opacity-90 mt-1">{cartCount} {cartCount === 1 ? 'item' : 'items'} in cart</span>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-[16px] font-[1000] tracking-tight">₹{cart.reduce((total, item) => total + (item.price * item.quantity), 0)}</span>
                                                <ChevronRight size={18} strokeWidth={4} />
                                            </div>
                                        </Link>
                                    </motion.div>
                                )}
                            </div>
                        </div>
                    </motion.div>
                </>
            )}
        </AnimatePresence>
    );
};

export default ProductDetailSheet;


