import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@core/context/AuthContext';
import { useSettings } from '@core/context/SettingsContext';
import { useLocation as useAppLocation } from '../context/LocationContext';
import {
    Phone,
    ShieldCheck,
    User,
    ShoppingBag,
    ChevronRight,
    MapPin,
    Zap,
    Utensils,
    Smartphone,
    ShoppingBasket,
    Heart,
    Star,
    ChevronLeft,
    Mail,
    Lock,
    Eye,
    EyeOff,
    Sparkles
} from 'lucide-react';
import { toast } from 'sonner';
import { customerApi } from '../services/customerApi';
import BgImage from '@/assets/image.png';
import DesktopCustomerAuth from '../components/auth/DesktopCustomerAuth';

const CATEGORIES = [
    {
        title: "Fresh Mutton",
        subtitle: "Farm-Fresh Goat & Lamb",
        icon: <ShieldCheck size={28} />,
        color: "#fef2f2",
        ring: "#ef4444",
        text: "#b91c1c",
        theme: "#b91c1c",
        shadow: "rgba(185, 28, 28, 0.3)",
        img: "https://images.unsplash.com/photo-1603048588665-791ca8aea617?auto=format&fit=crop&q=80&w=800"
    },
    {
        title: "Prime Cuts",
        subtitle: "100% Chemical-Free & Halal",
        icon: <ShoppingBag size={28} />,
        color: "#fff7ed",
        ring: "#f97316",
        text: "#c2410c",
        theme: "#c2410c",
        shadow: "rgba(194, 65, 12, 0.3)",
        img: "https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&q=80&w=800"
    },
    {
        title: "Tender Lamb",
        subtitle: "Hygienically Processed",
        icon: <Utensils size={28} />,
        color: "#fefce8",
        ring: "#eab308",
        text: "#a16207",
        theme: "#b45309",
        shadow: "rgba(180, 83, 9, 0.3)",
        img: "https://images.unsplash.com/photo-1558030006-450675393462?auto=format&fit=crop&q=80&w=800"
    },
    {
        title: "Farm To Table",
        subtitle: "Delivered With Fresh Care",
        icon: <ShieldCheck size={28} />,
        color: "#fdf2f8",
        ring: "#ec4899",
        text: "#be185d",
        theme: "#881337",
        shadow: "rgba(136, 19, 55, 0.3)",
        img: "https://images.unsplash.com/photo-1607623814075-e51df1bdc82f?auto=format&fit=crop&q=80&w=800"
    },
];

// Backend returns this code while the customer app is limited to test numbers
// (backend/app/utils/customerPilotAccess.js).
const PILOT_ACCESS_CODE = 'PILOT_ACCESS_ONLY';
const getPilotNotice = (error) => {
    const data = error?.response?.data;
    if (data?.result?.code !== PILOT_ACCESS_CODE) return null;
    return { title: data.result.title || "We're launching soon!", message: data.message };
};

const CustomerAuth = () => {
    const [isLoading, setIsLoading] = useState(false);
    const [pilotNotice, setPilotNotice] = useState(null);
    const [showOtp, setShowOtp] = useState(false);
    const [timer, setTimer] = useState(0);
    const [carouselIndex, setCarouselIndex] = useState(0);
    const { login } = useAuth();
    const { settings } = useSettings();
    const { currentLocation } = useAppLocation();
    const appName = settings?.appName || 'App';
    const logoUrl = settings?.logoUrl || '';
    const navigate = useNavigate();

    const [formData, setFormData] = useState(() => {
        return {
            phone: sessionStorage.getItem('auth_phone') || '',
            otp: ''
        };
    });
    const [isOtpFocused, setIsOtpFocused] = useState(false);
    const otpInputRef = useRef(null);

    useEffect(() => {
        if (showOtp) {
            const t = setTimeout(() => {
                otpInputRef.current?.focus();
            }, 200);
            return () => clearTimeout(t);
        }
    }, [showOtp]);

    useEffect(() => {
        sessionStorage.setItem('auth_phone', formData.phone);
    }, [formData.phone]);

    const activeCategory = CATEGORIES[carouselIndex];

    useEffect(() => {
        const interval = setInterval(() => {
            setCarouselIndex((prev) => (prev + 1) % CATEGORIES.length);
        }, 3000);
        return () => clearInterval(interval);
    }, []);

    useEffect(() => {
        let interval;
        if (timer > 0) {
            interval = setInterval(() => setTimer(t => t - 1), 1000);
        }
        return () => clearInterval(interval);
    }, [timer]);

    const handleSendOtp = async (e) => {
        e?.preventDefault();
        const rawDigits = (formData.phone || '').replace(/\D/g, '');
        if (rawDigits.length < 10) {
            toast.error('Please enter a valid 10-digit mobile number');
            return;
        }
        const phoneToUse = `+91${rawDigits.slice(-10)}`;
        const locationPayload = {
            ...(Number.isFinite(Number(currentLocation?.latitude)) &&
            Number.isFinite(Number(currentLocation?.longitude))
                ? {
                      lat: Number(currentLocation.latitude),
                      lng: Number(currentLocation.longitude),
                  }
                : {}),
            ...(currentLocation?.city ? { city: currentLocation.city } : {}),
        };
        setIsLoading(true);
        try {
            const res = await customerApi.sendLoginOtp({ phone: phoneToUse, ...locationPayload });
            setShowOtp(true);
            setTimer(30);
            toast.success('OTP sent to your phone!');
            // Mock OTP toast hidden for App Store submission
        } catch (error) {
            const notice = getPilotNotice(error);
            if (notice) {
                setShowOtp(false);
                setPilotNotice(notice);
                return;
            }
            const apiMessage = error?.response?.data?.message;
            toast.error(apiMessage || 'Failed to send OTP. Please try again.');
        } finally {
            setIsLoading(false);
        }
    };

    const handleVerifyOtp = async (e) => {
        e?.preventDefault();
        const code = (formData.otp || '').trim();
        if (code.length !== 4) {
            toast.error('Enter 4-digit code');
            return;
        }
        setIsLoading(true);
        try {
            let deviceId = localStorage.getItem('deviceId');
            if (!deviceId) {
                deviceId = 'dev_' + Math.random().toString(36).substring(2, 15);
                localStorage.setItem('deviceId', deviceId);
            }
            const rawDigits = (formData.phone || '').replace(/\D/g, '');
            const phoneToUse = `+91${rawDigits.slice(-10)}`;

            const response = await customerApi.verifyOtp({
                phone: phoneToUse,
                otp: code,
                deviceId,
                ...(Number.isFinite(Number(currentLocation?.latitude)) &&
                Number.isFinite(Number(currentLocation?.longitude))
                    ? {
                          lat: Number(currentLocation.latitude),
                          lng: Number(currentLocation.longitude),
                      }
                    : {}),
                ...(currentLocation?.city ? { city: currentLocation.city } : {}),
                fingerprint: {
                    userAgent: navigator.userAgent,
                    language: navigator.language,
                    screenResolution: `${window.screen.width}x${window.screen.height}`,
                }
            });
            if (response?.data?.result) {
                const { token, customer } = response.data.result;
                login({ ...customer, token, role: 'customer' });
                sessionStorage.removeItem('auth_phone');
                sessionStorage.removeItem('auth_email');
                sessionStorage.removeItem('auth_name');
                sessionStorage.removeItem('auth_isLogin');
                toast.success('Successfully Logged In!');
                navigate('/');
            }
        } catch (error) {
            const notice = getPilotNotice(error);
            if (notice) {
                setShowOtp(false);
                setPilotNotice(notice);
                return;
            }
            const apiMessage = error?.response?.data?.message;
            toast.error(apiMessage || 'Invalid OTP');
        } finally {
            setIsLoading(false);
        }
    };

    return (
        <>
            {/* ========================================================================= */}
            {/* MOBILE VIEW (< 768px): 100% UNTOUCHED ORIGINAL IMPLEMENTATION             */}
            {/* ========================================================================= */}
            <div className="md:hidden min-h-screen w-full relative flex items-center justify-center font-poppins overflow-hidden">

                {/* Dynamic Atmospheric Background */}
            <div 
                className="absolute inset-0 z-0 bg-cover bg-center bg-no-repeat transition-all duration-1000"
                style={{ backgroundImage: `url(${BgImage})` }}
            >
                <motion.div
                    animate={{ backgroundColor: activeCategory.color }}
                    transition={{ duration: 1.5 }}
                    className="absolute inset-0 opacity-80 backdrop-blur-sm"
                />
            </div>

            {/* Animated Blurred Blobs */}
            <div className="absolute inset-0 overflow-hidden pointer-events-none z-0">
                <motion.div
                    animate={{
                        backgroundColor: activeCategory.theme,
                        x: [0, 50, 0],
                        y: [0, 30, 0],
                        scale: [1, 1.2, 1]
                    }}
                    transition={{
                        backgroundColor: { duration: 1.5 },
                        x: { duration: 8, repeat: Infinity, ease: "easeInOut" },
                        y: { duration: 10, repeat: Infinity, ease: "easeInOut" },
                        scale: { duration: 12, repeat: Infinity, ease: "easeInOut" }
                    }}
                    className="absolute -top-24 -left-24 w-96 h-96 rounded-full blur-[100px] opacity-20"
                />
                <motion.div
                    animate={{
                        backgroundColor: activeCategory.theme,
                        x: [0, -40, 0],
                        y: [0, -60, 0],
                        scale: [1, 1.1, 1]
                    }}
                    transition={{
                        backgroundColor: { duration: 1.5 },
                        x: { duration: 9, repeat: Infinity, ease: "easeInOut" },
                        y: { duration: 7, repeat: Infinity, ease: "easeInOut" },
                        scale: { duration: 15, repeat: Infinity, ease: "easeInOut" }
                    }}
                    className="absolute -bottom-24 -right-24 w-[500px] h-[500px] rounded-full blur-[120px] opacity-30"
                />
            </div>

            {/* Premium Centered Card Container */}
            <div className="w-full sm:w-[92%] max-w-[400px] h-[100dvh] sm:h-[85vh] sm:max-h-[780px] bg-white relative z-10 overflow-hidden sm:rounded-[40px] shadow-[0_50px_100px_-20px_rgba(0,0,0,0.15)] border border-white/40 flex flex-col transition-colors duration-1000">

                {/* Scrollable Content Container */}
                <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar pb-20">

                    {/* Header: Immersive Category Visuals */}
                    <motion.div
                        animate={{ backgroundColor: activeCategory.theme }}
                        transition={{ duration: 1 }}
                        className="relative h-[240px] sm:h-[180px] shrink-0 w-full overflow-hidden"
                    >
                        <AnimatePresence mode="wait">
                            <motion.div
                                key={carouselIndex}
                                initial={{ opacity: 0, scale: 1.1 }}
                                animate={{ opacity: 1, scale: 1 }}
                                exit={{ opacity: 0, scale: 1.05 }}
                                transition={{ duration: 0.8 }}
                                className="absolute inset-0"
                            >
                                <img
                                    src={activeCategory.img}
                                    className="w-full h-full object-cover"
                                    loading="lazy"
                                    alt="banner"
                                />
                                <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-black/10 to-transparent opacity-60" style={{ backgroundImage: `linear-gradient(to bottom, rgba(0,0,0,0.4), rgba(0,0,0,0.1), ${activeCategory.theme})` }} />
                            </motion.div>
                        </AnimatePresence>

                        {/* Top Branding Bar with Back Button */}
                        <div className="absolute top-8 left-0 w-full px-6 flex items-center justify-between z-20">
                            <button
                                type="button"
                                onClick={() => {
                                    if (window.history.length > 1) {
                                        navigate(-1);
                                    } else {
                                        navigate('/');
                                    }
                                }}
                                aria-label="Go Back"
                                className="w-9 h-9 rounded-full bg-black/25 backdrop-blur-md border border-white/20 flex items-center justify-center text-white active:scale-90 transition-all cursor-pointer shadow-sm hover:bg-black/40"
                            >
                                <ChevronLeft size={22} strokeWidth={2.4} />
                            </button>
                            <img
                                src="/meatyns_logo_white.png"
                                alt={appName}
                                className="h-8 sm:h-7 w-auto object-contain select-none drop-shadow-md"
                            />
                        </div>

                        {/* Centered App Message */}
                        <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-8 text-white pt-10 sm:pt-6 z-10 pointer-events-none">
                            <motion.h2
                                initial={{ opacity: 0, y: 10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="text-2xl sm:text-3xl font-black tracking-wider leading-none mb-1.5 drop-shadow-[0_2px_8px_rgba(0,0,0,0.7)] font-anton uppercase"
                            >
                                MEATYNS INSIDE
                            </motion.h2>
                            <motion.p 
                                key={carouselIndex}
                                initial={{ opacity: 0, y: 4 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="text-[10px] sm:text-[11px] font-extrabold uppercase tracking-[3px] text-amber-300 drop-shadow-md"
                            >
                                {activeCategory.subtitle || 'Farm-Fresh Goat & Lamb'}
                            </motion.p>
                        </div>

                        {/* S-Curve Divider */}
                        <div className="absolute -bottom-1 left-0 w-full leading-[0]">
                            <svg viewBox="0 0 1440 320" preserveAspectRatio="none" className="w-full h-24 sm:h-16">
                                <path
                                    fill="#ffffff"
                                    d="M0,224L40,213.3C80,203,160,181,240,186.7C320,192,400,224,480,240C560,256,640,256,720,234.7C800,213,880,171,960,165.3C1040,160,1120,192,1200,208C1280,224,1360,224,1400,224L1440,224L1440,320L1400,320C1360,320,1280,320,1200,320C1120,320,1040,320,960,320C880,320,800,320,720,320C640,320,560,320,480,320C400,320,320,320,240,320C160,320,80,320,40,320L0,320Z"
                                />
                            </svg>
                        </div>
                    </motion.div>

                    {/* Circular Carousel Control */}
                    <div className="relative -mt-14 flex justify-center z-20">
                        <div
                            className="w-28 h-28 rounded-full border-4 border-white shadow-[0_15px_40px_rgba(97,218,251,0.2)] flex items-center justify-center overflow-hidden transition-shadow duration-1000"
                            style={{
                                backgroundColor: logoUrl ? '#FECB05' : '#ffffff',
                                boxShadow: `0 15px 40px ${activeCategory.shadow}`
                            }}
                        >
                            <AnimatePresence mode="wait">
                                    <motion.div
                                        key={carouselIndex}
                                        initial={{ opacity: 0, scale: 0.5, rotate: -20 }}
                                        animate={{ opacity: 1, scale: 1, rotate: 0 }}
                                        exit={{ opacity: 0, scale: 1.5, rotate: 20 }}
                                        className="w-full h-full flex items-center justify-center"
                                        style={{ color: activeCategory.text }}
                                    >
                                        {logoUrl ? (
                                            <div className="w-full h-full flex items-center justify-center p-3">
                                                <img
                                                    src={logoUrl}
                                                    alt={`${appName} logo`}
                                                    loading="lazy"
                                                    className="w-full h-full object-contain select-none"
                                                />
                                            </div>
                                        ) : (
                                            <div className="w-full h-full flex items-center justify-center" style={{ backgroundColor: activeCategory.color }}>
                                                {activeCategory.icon}
                                            </div>
                                        )}
                                    </motion.div>
                            </AnimatePresence>
                        </div>
                    </div>


                    {/* Authentication Form Block */}
                    <div className="px-6 pt-6 pb-10 sm:pt-4 sm:pb-6">
                        <AnimatePresence mode="wait">
                            {!showOtp ? (
                                <motion.div
                                    key="phone-step"
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, x: -20 }}
                                    className="space-y-6 sm:space-y-5"
                                >
                                    <div className="space-y-1.5 text-center">
                                        <h3 className="text-xl sm:text-2xl font-normal font-anton text-gray-900 tracking-wide uppercase">
                                            Login with Phone
                                        </h3>
                                        <p className="text-[11px] font-bold text-gray-400 uppercase tracking-widest leading-none">
                                            Enter your mobile number to get OTP
                                        </p>
                                        <p className="text-sm font-bold text-[#C81017] pt-1">
                                            Tap. Order. Enjoy Freshness.
                                        </p>
                                    </div>

                                    <form onSubmit={handleSendOtp} className="space-y-4 sm:space-y-3">
                                        <div className="relative flex items-center">
                                            <div className="absolute left-4 top-1/2 -translate-y-1/2 flex items-center gap-2 pointer-events-none text-gray-500">
                                                <Phone size={18} className="text-gray-400" />
                                                <span className="text-sm font-black text-gray-800 tracking-wide">+91</span>
                                                <span className="w-[1px] h-5 bg-gray-200"></span>
                                            </div>
                                            <input
                                                required
                                                type="tel"
                                                inputMode="numeric"
                                                maxLength={10}
                                                name="phone"
                                                value={formData.phone}
                                                placeholder="Enter 10-digit number"
                                                className="w-full bg-gray-50 border border-gray-100 rounded-2xl pl-24 pr-4 py-4 sm:py-3.5 text-sm font-bold text-gray-800 outline-none focus:bg-white transition-all tracking-wider placeholder:font-normal placeholder:tracking-normal placeholder:text-gray-400"
                                                onChange={(e) => {
                                                    const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                                                    setFormData({ ...formData, phone: val });
                                                }}
                                                onFocus={(e) => e.target.style.borderColor = activeCategory.theme}
                                                onBlur={(e) => e.target.style.borderColor = '#F3F4F6'}
                                            />
                                        </div>

                                        <button
                                            type="submit"
                                            disabled={isLoading || (formData.phone || '').replace(/\D/g, '').length < 10}
                                            className="w-full text-white py-4 sm:py-3.5 rounded-[24px] text-xs font-black tracking-[3px] flex items-center justify-center gap-3 active:scale-95 transition-all uppercase disabled:opacity-50"
                                            style={{ backgroundColor: activeCategory.theme, boxShadow: `0 20px 40px ${activeCategory.shadow}` }}
                                        >
                                            {isLoading ? 'Sending...' : 'Send OTP'}
                                            <ChevronRight size={18} />
                                        </button>
                                    </form>

                                    {/* Welcome Intro Section in Beautiful Lettering - Below Number Field */}
                                    <div className="pt-4 border-t border-dashed border-stone-200/90 text-center space-y-2">
                                        <div className="flex items-center justify-center gap-2">
                                            <span className="w-8 h-[1px] bg-gradient-to-r from-transparent to-amber-400"></span>
                                            <h4 
                                                className="text-base sm:text-lg font-bold text-stone-900 tracking-wide"
                                                style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
                                            >
                                                Welcome to Meatyns
                                            </h4>
                                            <span className="w-8 h-[1px] bg-gradient-to-l from-transparent to-amber-400"></span>
                                        </div>

                                        <p 
                                            className="text-[12px] sm:text-[13px] text-stone-600 leading-relaxed font-normal italic px-1"
                                            style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
                                        >
                                            &ldquo;Where freshness meets authenticity. We bring you farm-fresh goat, sheep &amp; lamb meat &ndash; hygienically processed, chemical-free, and delivered with care. With premium cuts and farm-to-table delivery, we ensure your family enjoys healthy, flavorful meals every day.&rdquo;
                                        </p>

                                        <div className="pt-1 flex items-center justify-center gap-1.5 flex-wrap">
                                            <span className="text-[9px] font-bold px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200/70 uppercase tracking-wider">
                                                Goat &bull; Sheep &bull; Lamb
                                            </span>
                                            <span className="text-[9px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200/70 uppercase tracking-wider">
                                                100% Chemical-Free
                                            </span>
                                            <span className="text-[9px] font-bold px-2.5 py-0.5 rounded-full bg-red-50 text-red-800 border border-red-200/70 uppercase tracking-wider">
                                                Farm to Table
                                            </span>
                                        </div>
                                    </div>

                                    {/* Legal Agreement Footer */}
                                    <div className="pt-2 flex flex-col items-center gap-1">
                                        <p className="text-[9px] text-gray-400 font-bold uppercase tracking-widest text-center">
                                            By continuing, you agree to our
                                        </p>
                                        <div className="flex items-center gap-1.5 underline decoration-gray-200 underline-offset-4">
                                            <a 
                                                href="/terms"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-[10px] font-black uppercase tracking-widest hover:text-gray-900 transition-colors"
                                                style={{ color: activeCategory.theme }}
                                            >
                                                Terms & Condition
                                            </a>
                                            <span className="text-[8px] text-gray-300">•</span>
                                            <a 
                                                href="/privacy"
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="text-[10px] font-black uppercase tracking-widest hover:text-gray-900 transition-colors"
                                                style={{ color: activeCategory.theme }}
                                            >
                                                Privacy Policy
                                            </a>
                                        </div>
                                    </div>
                                </motion.div>
                            ) : (
                                <motion.div
                                    key="otp-view"
                                    initial={{ opacity: 0, x: 20 }}
                                    animate={{ opacity: 1, x: 0 }}
                                    exit={{ opacity: 0, x: -20 }}
                                    className="space-y-8"
                                >
                                    <div className="flex items-center gap-4">
                                        <button
                                            type="button"
                                            onClick={() => setShowOtp(false)}
                                            className="w-10 h-10 bg-gray-50 border border-gray-100 rounded-full flex items-center justify-center text-gray-400 hover:text-gray-700 transition-colors"
                                        >
                                            <ChevronLeft size={20} />
                                        </button>
                                        <div>
                                            <h3 className="text-xl font-black text-gray-900 tracking-tight">Verify Code</h3>
                                            <p className="text-[11px] font-bold tracking-wide text-gray-500">
                                                Sent to +91 {formData.phone}
                                                <button
                                                    type="button"
                                                    onClick={() => setShowOtp(false)}
                                                    className="ml-2 underline font-bold"
                                                    style={{ color: activeCategory.theme }}
                                                >
                                                    Change
                                                </button>
                                            </p>

                                        </div>
                                    </div>

                                    <form onSubmit={handleVerifyOtp} className="space-y-8">
                                        {/* Unified OTP Container: Prevents iOS keyboard/viewport jumps across boxes */}
                                        <div 
                                            className="relative w-full cursor-pointer"
                                            onClick={() => otpInputRef.current?.focus()}
                                        >
                                            {/* Single unified input capturing all 4 digits */}
                                            <input
                                                ref={otpInputRef}
                                                type="tel"
                                                inputMode="numeric"
                                                autoComplete="one-time-code"
                                                pattern="[0-9]*"
                                                maxLength={4}
                                                value={formData.otp || ''}
                                                onChange={(e) => {
                                                    const val = e.target.value.replace(/\D/g, '').slice(0, 4);
                                                    setFormData(prev => ({ ...prev, otp: val }));
                                                }}
                                                onFocus={() => setIsOtpFocused(true)}
                                                onBlur={() => setIsOtpFocused(false)}
                                                className="absolute inset-0 w-full h-full opacity-0 z-20 cursor-pointer text-[16px]"
                                                aria-label="4-digit OTP code"
                                                autoFocus
                                            />

                                            {/* 4 Visual Digit Display Boxes */}
                                            <div className="flex justify-between gap-3 px-1 pointer-events-none">
                                                {[0, 1, 2, 3].map((i) => {
                                                    const digit = (formData.otp || '')[i] || '';
                                                    const isCurrent = isOtpFocused && (formData.otp || '').length === i;
                                                    const isFilled = Boolean(digit);

                                                    return (
                                                        <div
                                                            key={i}
                                                            className="w-14 h-16 bg-white border-2 rounded-3xl flex items-center justify-center text-center text-2xl font-black outline-none transition-all select-none"
                                                            style={{
                                                                borderColor: isCurrent || isFilled ? activeCategory.theme : '#E5E7EB',
                                                                color: activeCategory.theme,
                                                                boxShadow: isCurrent
                                                                    ? '0 20px 45px rgba(15,23,42,0.18)'
                                                                    : isFilled
                                                                    ? '0 16px 35px rgba(15,23,42,0.12)'
                                                                    : '0 10px 25px rgba(15,23,42,0.06)'
                                                            }}
                                                        >
                                                            {digit ? (
                                                                <span>{digit}</span>
                                                            ) : isCurrent ? (
                                                                <span 
                                                                    className="w-0.5 h-6 rounded-full animate-pulse" 
                                                                    style={{ backgroundColor: activeCategory.theme }} 
                                                                />
                                                            ) : null}
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>

                                        <div className="space-y-4">
                                            <button
                                                type="submit"
                                                disabled={isLoading || (formData.otp || '').length !== 4}
                                                className="w-full bg-gray-900 text-white py-4 rounded-[24px] text-xs font-black tracking-[4px] shadow-xl flex items-center justify-center gap-3 uppercase active:scale-95 transition-all disabled:opacity-50"
                                            >
                                                {isLoading ? 'Authenticating...' : `Enter ${appName}`}
                                            </button>
                                            <div className="flex justify-center">
                                                <button
                                                    type="button"
                                                    disabled={timer > 0}
                                                    onClick={handleSendOtp}
                                                    className={`text-[10px] font-black uppercase tracking-widest ${timer > 0 ? 'text-gray-300' : 'underline'}`}
                                                    style={{ color: timer > 0 ? undefined : activeCategory.theme }}
                                                >
                                                    {timer > 0 ? `Resend Code in ${timer}s` : 'Resend Now'}
                                                </button>
                                            </div>
                                        </div>
                                    </form>
                                </motion.div>
                            )}
                        </AnimatePresence>
                    </div>

                </div>
            </div>
            </div>

            {/* ========================================================================= */}
            {/* DESKTOP VIEW (>= 768px): REFERENCE IMAGE MATCHING                         */}
            {/* ========================================================================= */}
            <DesktopCustomerAuth
                formData={formData}
                setFormData={setFormData}
                showOtp={showOtp}
                setShowOtp={setShowOtp}
                handleSendOtp={handleSendOtp}
                handleVerifyOtp={handleVerifyOtp}
                isLoading={isLoading}
                timer={timer}
            />

            {/* Pilot / testing-phase notice for numbers that are not on the test list */}
            <AnimatePresence>
                {pilotNotice && (
                    <motion.div
                        className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 px-4"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        onClick={() => setPilotNotice(null)}
                    >
                        <motion.div
                            role="dialog"
                            aria-modal="true"
                            aria-labelledby="pilot-notice-title"
                            className="w-full max-w-sm rounded-3xl bg-white p-6 text-center shadow-2xl"
                            initial={{ scale: 0.9, y: 20 }}
                            animate={{ scale: 1, y: 0 }}
                            exit={{ scale: 0.9, y: 20 }}
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-red-50 text-red-700">
                                <Sparkles size={30} />
                            </div>
                            <h2 id="pilot-notice-title" className="mb-2 text-xl font-bold text-gray-900">
                                {pilotNotice.title}
                            </h2>
                            <p className="mb-6 text-sm leading-relaxed text-gray-600">
                                {pilotNotice.message}
                            </p>
                            <button
                                type="button"
                                onClick={() => setPilotNotice(null)}
                                className="w-full rounded-2xl bg-red-700 py-3 font-semibold text-white transition hover:bg-red-800"
                            >
                                Okay, got it
                            </button>
                        </motion.div>
                    </motion.div>
                )}
            </AnimatePresence>
        </>
    );
};

export default CustomerAuth;


