import React, { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { Heart, Plus, Minus, Star, ShieldCheck, Clock, ArrowLeft, MessageSquare } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { useToast } from '@shared/components/ui/Toast';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { customerApi } from '../services/customerApi';
import { useLocation as useAppLocation } from '../context/LocationContext';
import { applyCloudinaryTransform } from '@/core/utils/imageUtils';
import { useSettings } from '@core/context/SettingsContext';
import Lottie from 'lottie-react';
import ProductSeo from '../components/seo/ProductSeo';
import { trackViewContent } from '@/core/meta/pixelService';
import { cleanProductName } from "@/core/utils/productName";
import ServingOutletStrip from '../components/shared/ServingOutletStrip';
import { ARRIVING_SHORTLY, isProductBuyable } from '@shared/utils/productAvailability';

const ProductDetailPage = () => {
    const { id } = useParams();
    const navigate = useNavigate();
    const { cart, addToCart, updateQuantity } = useCart();
    const { toggleWishlist: toggleWishlistGlobal, isInWishlist } = useWishlist();
    const { showToast } = useToast();
    const { currentLocation } = useAppLocation();
    const { settings } = useSettings();

    const [product, setProduct] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState(null);
    const [activeImage, setActiveImage] = useState('');
    const [reviews, setReviews] = useState([]);
    const [reviewLoading, setReviewLoading] = useState(false);
    const [isSubmittingReview, setIsSubmittingReview] = useState(false);
    const [newReview, setNewReview] = useState({ rating: 5, comment: '' });
    const [noServiceData, setNoServiceData] = useState(null);

    // Dynamically load no-service Lottie on mount
    useEffect(() => {
        import('@/assets/lottie/animation.json')
            .then((m) => setNoServiceData(m.default))
            .catch(() => {});
    }, []);

    const fetchData = async (showLoader = true) => {
        if (showLoader) setIsLoading(true);
        setError(null);
        try {
            const hasValidLocation =
                Number.isFinite(currentLocation?.latitude) &&
                Number.isFinite(currentLocation?.longitude);

            const params = hasValidLocation ? {
                lat: currentLocation.latitude,
                lng: currentLocation.longitude
            } : {};

            const res = await customerApi.getProductById(id, params);
            if (res.data.success) {
                const p = res.data.result;
                const formatted = {
                    ...p,
                    id: p._id,
                    images: [p.mainImage, ...(p.galleryImages || [])].filter(Boolean)
                };
                setProduct(formatted);
                trackViewContent(formatted);
                setActiveImage(formatted.images[0] || 'https://images.unsplash.com/photo-1542838132-92c53300491e?q=80&w=600&auto=format&fit=crop');
                fetchReviews();
            }
        } catch (err) {
            console.error("Fetch product error:", err);
            setError(err.response?.data?.message || "Failed to load product");
        } finally {
            setIsLoading(false);
        }
    };

    const fetchReviews = async () => {
        try {
            setReviewLoading(true);
            const res = await customerApi.getProductReviews(id);
            if (res.data.success) {
                setReviews(res.data.results || []);
            }
        } catch (error) {
            console.error("Fetch reviews error:", error);
        } finally {
            setReviewLoading(false);
        }
    };

    useEffect(() => {
        if (id) {
            fetchData();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [id]);

    useEffect(() => {
        if (id && product) {
            fetchData(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentLocation?.latitude, currentLocation?.longitude]);

    const handleReviewSubmit = async (e) => {
        e.preventDefault();
        if (!newReview.comment.trim()) return;

        try {
            setIsSubmittingReview(true);
            const res = await customerApi.submitReview({
                productId: id,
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

    const handleToggleWishlist = () => {
        if (!product) return;
        toggleWishlistGlobal(product);
        const isWishlisted = isInWishlist(product.id);
        showToast(
            isWishlisted ? `${product.name} removed from wishlist` : `${product.name} added to wishlist`,
            isWishlisted ? 'info' : 'success'
        );
    };

    if (isLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-white">
                <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    if (error || !product) {
        return (
            <div className="min-h-screen bg-white py-20 px-8 flex flex-col items-center justify-center text-center">
                <div className="w-64 h-64 mb-6">
                    {noServiceData ? (
                        <Lottie animationData={noServiceData} loop={true} />
                    ) : (
                        <div className="w-64 h-64" />
                    )}
                </div>
                <h3 className="text-3xl font-anton font-normal tracking-wide mb-4 uppercase text-slate-800">
                    Item <span className="text-primary">Unavailable</span>
                </h3>
                <p className="text-slate-500 font-bold text-sm max-w-[280px] mb-8 leading-relaxed">
                    {error === "Product not available in your area" 
                        ? "This item is not available at your current location yet." 
                        : "We couldn't load this product details. Try again later!"}
                </p>
                <div className="flex flex-col gap-3 w-full max-w-xs">
                    <button 
                        onClick={() => navigate('/')}
                        className="px-10 py-4 bg-slate-900 text-white rounded-2xl font-black text-sm uppercase tracking-widest hover:bg-slate-800 active:scale-95 transition-all shadow-xl shadow-black/10"
                    >
                        Go to Home
                    </button>
                    <button 
                        onClick={() => navigate(-1)}
                        className="px-10 py-4 bg-white text-slate-900 border border-slate-200 rounded-2xl font-black text-sm uppercase tracking-widest hover:bg-slate-50 active:scale-95 transition-all"
                    >
                        Go Back
                    </button>
                </div>
            </div>
        );
    }

    const cartItem = cart.find(item => item.id === product.id);
    const quantity = cartItem ? cartItem.quantity : 0;
    const isWishlisted = isInWishlist(product.id);

    return (
        <div className="relative z-10 py-6 md:py-8 w-full max-w-[1920px] mx-auto px-4 md:px-[50px] animate-in fade-in duration-700">
            <ProductSeo product={product} reviews={reviews} />
            <Link to={-1} className="inline-flex items-center gap-2 text-slate-500 hover:text-primary font-bold mb-6 transition-colors group">
                <ArrowLeft size={20} className="group-hover:-translate-x-1 transition-transform" /> Back
            </Link>

            <div className="flex flex-col lg:flex-row gap-10 xl:gap-16">
                <div className="lg:w-[45%] xl:w-[40%] space-y-4">
                    <div className="relative aspect-square rounded-[2rem] overflow-hidden bg-white border border-slate-100 shadow-sm transition-all hover:shadow-xl group">
                        <img
                            src={applyCloudinaryTransform(activeImage, "f_auto,q_auto,w_800")}
                            alt={product.name}
                            loading="lazy"
                            className="w-full h-full object-contain p-2 md:p-4 transition-transform duration-700 group-hover:scale-105"
                        />
                        <button
                            onClick={handleToggleWishlist}
                            className={cn(
                                "absolute top-5 right-5 p-3.5 rounded-full shadow-2xl transition-all duration-300 hover:scale-110",
                                isWishlisted ? "bg-red-50 text-red-500" : "bg-white text-slate-400"
                            )}
                        >
                            <Heart size={20} className={cn(isWishlisted && "fill-current")} />
                        </button>
                    </div>

                    <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-hide">
                        {product.images.map((img, idx) => (
                            <button
                                key={idx}
                                onClick={() => setActiveImage(img)}
                                className={cn(
                                    "relative h-20 w-20 md:h-24 md:w-24 rounded-2xl overflow-hidden flex-shrink-0 transition-all border-2",
                                    activeImage === img ? "border-primary shadow-lg scale-95" : "border-transparent opacity-70 hover:opacity-100"
                                )}
                            >
                                <img src={applyCloudinaryTransform(img, "f_auto,q_auto,w_150")} alt={`Angle ${idx}`} loading="lazy" className="w-full h-full object-contain p-1" />
                            </button>
                        ))}
                    </div>
                </div>

                <div className="lg:w-[55%] xl:w-[60%] space-y-6 md:space-y-8">
                    <div>
                        <div className="flex items-center gap-3 mb-4">
                            <span className="bg-primary/10 text-primary px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border border-primary/20">
                                {product.categoryId?.name || 'Essential'}
                            </span>
                            <div className="flex items-center gap-1 text-orange-500 font-bold bg-orange-50 px-3 py-0.5 rounded-full text-xs">
                                <Star size={12} fill="currentColor" /> 4.8 ({reviews.length > 0 ? reviews.length : '120+'})
                            </div>
                        </div>

                        <h1 className="text-3xl md:text-4xl font-black text-slate-800 leading-tight mb-3">
                            {cleanProductName(product.name)}
                        </h1>

                        <ServingOutletStrip className="mb-4 w-fit" />

                        <div className="flex items-baseline gap-4 mb-5">
                            <span className="text-4xl font-black text-primary">₹{product.salePrice || product.price}</span>
                            {(product.salePrice && product.salePrice < product.price) && (
                                <span className="text-lg text-slate-400 line-through font-bold">₹{product.price}</span>
                            )}
                            {product.salePrice && product.salePrice < product.price && (
                                <span className="text-xs bg-red-50 text-red-500 px-2 py-1 rounded-lg font-black uppercase">
                                    {Math.round(((product.price - product.salePrice) / product.price) * 100)}% OFF
                                </span>
                            )}
                        </div>

                        <p className="text-slate-600 text-lg leading-relaxed mb-6 font-medium max-w-2xl">
                            {product.description || "Fresh and premium quality product sourced directly from local vendors."}
                        </p>
                    </div>

                        <div className="flex flex-wrap items-center gap-3 mb-4">
                            <div className="flex items-center gap-2 text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-xl text-xs font-bold w-fit">
                                <span className="flex items-center gap-1.5">
                                    <Clock size={14} /> Delivered in 10-15 mins
                                </span>
                            </div>
                            {product.isScheduled && (
                                <div className="flex items-center gap-2 text-amber-800 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-xl text-xs font-bold w-fit">
                                    <Clock size={14} className="text-amber-600" />
                                    <span>
                                        Available: {product.availableFromTime && product.availableToTime ? `${product.availableFromTime} – ${product.availableToTime}` : "Scheduled"}
                                        {Array.isArray(product.scheduleDays) && product.scheduleDays.length > 0 ? ` (${product.scheduleDays.join(', ')})` : ""}
                                    </span>
                                </div>
                            )}
                        </div>

                    {/* Structured Meat Attributes (if present) */}
                    {(product.cutType || product.boneType || product.skinType || product.freshness) && (
                        <div className="flex flex-wrap gap-2 mb-6">
                            {product.cutType && (
                                <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-50 text-amber-900 border border-amber-200">
                                    Cut: {product.cutType.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                                </span>
                            )}
                            {product.boneType && product.boneType !== 'not_applicable' && (
                                <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-50 text-rose-900 border border-rose-200">
                                    {product.boneType === 'bone_in' ? 'Bone-In' : 'Boneless'}
                                </span>
                            )}
                            {product.skinType && product.skinType !== 'not_applicable' && (
                                <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-50 text-blue-900 border border-blue-200">
                                    {product.skinType === 'skin_on' ? 'Skin-On' : 'Skinless'}
                                </span>
                            )}
                            {product.freshness && product.freshness !== 'not_applicable' && (
                                <span className="inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-900 border border-emerald-200">
                                    {product.freshness.charAt(0).toUpperCase() + product.freshness.slice(1)}
                                </span>
                            )}
                        </div>
                    )}

                    {/* Buy More, Save More Tiered Volume Pricing Chips */}
                    {Array.isArray(product.tieredPricing) && product.tieredPricing.length > 0 && (
                        <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-4 mb-4">
                            <div className="flex items-center gap-2 mb-2">
                                <span className="text-amber-900 text-xs font-black uppercase tracking-wider">
                                    ⚡ Buy More, Save More (Volume Pricing)
                                </span>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                                {product.tieredPricing.map((tier, idx) => {
                                    const effectiveUnit = Number(tier.fixedUnitPrice) > 0
                                        ? Number(tier.fixedUnitPrice)
                                        : Math.round((Number(product.salePrice) || Number(product.price)) * (1 - (Number(tier.discountPercentage) || 0) / 100));
                                    return (
                                        <div key={idx} className="bg-white rounded-xl p-2.5 border border-amber-200 text-center shadow-xs">
                                            <p className="text-[11px] font-black text-slate-800">Buy {tier.minQty}+ units</p>
                                            <p className="text-sm font-black text-primary">
                                                ₹{effectiveUnit} <span className="text-[10px] font-normal text-slate-400">/unit</span>
                                            </p>
                                            {Number(tier.discountPercentage) > 0 && (
                                                <span className="inline-block mt-1 bg-emerald-100 text-emerald-800 text-[9px] font-bold px-1.5 py-0.5 rounded-full">
                                                    Save {tier.discountPercentage}%
                                                </span>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    <div className="grid grid-cols-3 gap-4 mb-6">
                        <div className="bg-white p-4 rounded-2xl border border-slate-100 text-center shadow-sm">
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Unit / Measure</p>
                            <p className="text-sm font-black text-slate-800">
                                {product.unit && product.unitValue ? `${product.unitValue} ${product.unit}` : (product.weight || 'N/A')}
                            </p>
                        </div>
                        <div className="bg-white p-4 rounded-2xl border border-slate-100 text-center shadow-sm">
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Availability</p>
                            <p className="text-sm font-black text-slate-800">{isProductBuyable(product) ? 'Available' : ARRIVING_SHORTLY}</p>
                        </div>
                        <div className="bg-white p-4 rounded-2xl border border-slate-100 text-center shadow-sm">
                            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1">Brand</p>
                            <p className="text-sm font-black text-slate-800">{product.brand || 'Premium'}</p>
                        </div>
                    </div>

                    {/* Add to Cart / Quantity Controls */}
                    <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-slate-100">
                        {quantity > 0 ? (
                            <div className="flex items-center gap-3 bg-slate-900 text-white px-5 py-3 rounded-2xl shadow-lg">
                                <button
                                    type="button"
                                    onClick={() => updateQuantity(product.id, -1)}
                                    className="w-8 h-8 flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 transition-all text-white font-bold cursor-pointer"
                                    aria-label="Decrease quantity"
                                >
                                    <Minus size={16} />
                                </button>
                                <span className="font-black text-base px-2">{quantity} in cart</span>
                                <button
                                    type="button"
                                    onClick={() => updateQuantity(product.id, 1)}
                                    className="w-8 h-8 flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-700 active:scale-95 transition-all text-white font-bold cursor-pointer"
                                    aria-label="Increase quantity"
                                >
                                    <Plus size={16} />
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                disabled={!isProductBuyable(product)}
                                onClick={() => {
                                    if (!isProductBuyable(product)) return;
                                    addToCart(product);
                                    showToast(`${product.name} added to cart`, 'success');
                                }}
                                className="flex-1 max-w-xs h-14 bg-primary hover:brightness-105 active:scale-95 text-slate-950 font-black rounded-2xl shadow-xl shadow-primary/20 flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {isProductBuyable(product) ? (<><Plus size={18} strokeWidth={3} /> ADD TO CART</>) : ARRIVING_SHORTLY.toUpperCase()}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => navigate('/cart')}
                            className="h-14 px-6 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold rounded-2xl flex items-center justify-center gap-2 transition-all cursor-pointer"
                        >
                            View Cart
                        </button>
                    </div>
                </div>
            </div>

            <div className="mt-20 border-t border-slate-100 pt-16">
                <div className="flex flex-col lg:flex-row gap-12">
                    <div className="lg:w-[40%]">
                        <div className="bg-white p-8 rounded-[2.5rem] border border-slate-100 shadow-sm sticky top-24">
                            <h3 className="text-2xl font-black text-slate-800 mb-2">Write a Review</h3>
                            <p className="text-slate-500 font-medium mb-6 text-sm">Share your experience with this product</p>

                            <form onSubmit={handleReviewSubmit} className="space-y-6">
                                <div className="space-y-3">
                                    <label className="text-xs font-black text-slate-400 uppercase tracking-widest">Your Rating</label>
                                    <div className="flex gap-2">
                                        {[1, 2, 3, 4, 5].map((star) => (
                                            <button
                                                key={star}
                                                type="button"
                                                onClick={() => setNewReview({ ...newReview, rating: star })}
                                                className={cn(
                                                    "h-12 w-12 rounded-xl flex items-center justify-center transition-all",
                                                    newReview.rating >= star ? "bg-orange-50 text-orange-500" : "bg-slate-50 text-slate-300"
                                                )}
                                            >
                                                <Star className={cn("h-6 w-6", newReview.rating >= star && "fill-current")} />
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                <div className="space-y-3">
                                    <label className="text-xs font-black text-slate-400 uppercase tracking-widest">Comment</label>
                                    <textarea
                                        value={newReview.comment}
                                        onChange={(e) => setNewReview({ ...newReview, comment: e.target.value })}
                                        placeholder="What did you like or dislike?"
                                        className="w-full bg-slate-50 border-none rounded-2xl p-4 text-sm font-bold min-h-[120px] outline-none ring-1 ring-transparent focus:ring-primary/20 transition-all"
                                    />
                                </div>

                                <Button
                                    type="submit"
                                    disabled={isSubmittingReview}
                                    className="w-full h-14 bg-slate-900 hover:bg-slate-800 text-white font-black rounded-2xl shadow-xl transition-all active:scale-95"
                                >
                                    {isSubmittingReview ? "SUBMITTING..." : "SUBMIT REVIEW"}
                                </Button>
                            </form>
                        </div>
                    </div>

                    <div className="lg:w-[60%] space-y-8">
                        <div className="flex items-center justify-between mb-4">
                            <h3 className="text-3xl font-black text-slate-800">Customer Reviews</h3>
                            <div className="flex items-center gap-2 px-4 py-2 bg-primary/5 rounded-xl border border-primary/10">
                                <MessageSquare size={18} className="text-primary" />
                                <span className="font-black text-primary">{reviews.length} Verified</span>
                            </div>
                        </div>

                        {reviewLoading ? (
                            <div className="flex justify-center p-20">
                                <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin" />
                            </div>
                        ) : reviews.length > 0 ? (
                            <div className="space-y-6">
                                {reviews.map((review) => (
                                    <div key={review._id} className="p-8 rounded-[2rem] bg-white border border-slate-100 shadow-sm">
                                        <div className="flex justify-between items-start mb-4">
                                            <div className="flex items-center gap-4">
                                                <div className="h-12 w-12 rounded-2xl bg-slate-50 flex items-center justify-center font-black text-slate-400 text-xl">
                                                    {review.userId?.name?.[0] || "?"}
                                                </div>
                                                <div>
                                                    <h4 className="font-black text-slate-800">{review.userId?.name || "Anonymous"}</h4>
                                                    <div className="flex items-center gap-1">
                                                        {[...Array(5)].map((_, i) => (
                                                            <Star
                                                                key={i}
                                                                size={12}
                                                                className={cn(i < review.rating ? "text-orange-400 fill-orange-400" : "text-slate-200")}
                                                            />
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>
                                            <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">{new Date(review.createdAt).toLocaleDateString()}</span>
                                        </div>
                                        <p className="text-slate-600 font-medium leading-relaxed">{review.comment}</p>
                                    </div>
                                ))}
                            </div>
                        ) : (
                            <div className="p-20 text-center rounded-[3rem] bg-slate-50 border-2 border-dashed border-slate-200">
                                <p className="text-slate-400 font-black uppercase text-sm">No reviews yet. Be the first!</p>
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ProductDetailPage;
