import React from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { motion } from "framer-motion";
import { CheckCircle2, Clock3, ShieldAlert, ShieldCheck } from "lucide-react";
import { useAuth } from "@core/context/AuthContext";
import { useSettings } from "@core/context/SettingsContext";

const DeliveryApplicationPending = () => {
  const location = useLocation();
  const { isAuthenticated, role, user, isLoading } = useAuth();
  const { settings } = useSettings();

  const appName = settings?.appName || "App";
  const logoUrl = settings?.logoUrl || "";

  const rawStatus =
    location.state?.applicationStatus || user?.applicationStatus;
  const applicationStatus =
    rawStatus && rawStatus !== "pending"
      ? rawStatus
      : user?.isVerified
        ? "approved"
        : "pending";
  const rejectionReason =
    location.state?.rejectionReason || user?.rejectionReason || "";

  if (!isLoading && isAuthenticated && role === "delivery") {
    const isApproved =
      user?.isVerified === true && applicationStatus === "approved";

    if (isApproved) {
      return <Navigate to="/delivery/dashboard" replace />;
    }
  }

  const isRejected = applicationStatus === "rejected";
  const isDeactivated = applicationStatus === "deactivated";
  const isBlocked = isRejected || isDeactivated;

  return (
    <div className="min-h-screen bg-[#F0F4FF] flex flex-col items-center justify-center py-8 px-4 font-['Outfit',_sans-serif] relative overflow-hidden">
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-32 -left-32 w-80 h-80 bg-brand-200/40 rounded-full blur-3xl" />
        <div className="absolute -bottom-32 -right-32 w-96 h-96 bg-purple-200/30 rounded-full blur-3xl" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.4 }}
        className="w-full max-w-[460px] relative z-10"
      >
        <div className="bg-white rounded-[2.5rem] shadow-[0_24px_60px_rgba(99,102,241,0.1)] border border-brand-50 overflow-hidden p-6 sm:p-8">
          <div className="flex items-center justify-between gap-3 mb-6">
            <div className="inline-flex items-center gap-2.5 rounded-2xl border border-gray-100 bg-gray-50 px-3.5 py-2">
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt={`${appName} logo`}
                  className="h-7 w-7 object-contain"
                />
              ) : (
                <ShieldCheck className="h-5 w-5 text-brand-600" />
              )}
              <span className="text-xs font-black text-gray-800">
                {appName} Partner
              </span>
            </div>

            <div
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider ${
                isBlocked
                  ? "bg-rose-50 text-rose-600 border border-rose-100"
                  : "bg-amber-50 text-amber-700 border border-amber-200"
              }`}
            >
              {isBlocked ? (
                <ShieldAlert className="h-3.5 w-3.5" />
              ) : (
                <Clock3 className="h-3.5 w-3.5" />
              )}
              {isDeactivated ? "Deactivated" : isRejected ? "Application Rejected" : "Under Review"}
            </div>
          </div>

          <div className="flex justify-center mb-5">
            <div
              className={`w-16 h-16 rounded-3xl flex items-center justify-center ${
                isBlocked
                  ? "bg-rose-50 text-rose-600"
                  : "bg-amber-50 text-amber-600"
              }`}
            >
              {isBlocked ? (
                <ShieldAlert className="w-8 h-8" />
              ) : (
                <Clock3 className="w-8 h-8" />
              )}
            </div>
          </div>

          <h1 className="text-2xl font-black text-gray-900 text-center leading-tight">
            {isDeactivated
              ? "Your account is deactivated"
              : isRejected
              ? "Your delivery application needs attention"
              : "Your account is under review"}
          </h1>

          <p className="mt-3 text-sm text-gray-500 font-medium text-center leading-relaxed">
            {isDeactivated
              ? "You cannot log in or take orders right now. Please contact support."
              : isRejected
              ? "You cannot log in to the delivery dashboard because your application was rejected. Please contact support or register again with updated details."
              : "Thank you for registering! Your details and documents have been sent to the admin for approval. You will be able to log in once the admin approves your account."}
          </p>

          {rejectionReason ? (
            <div className="mt-5 rounded-2xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-sm text-rose-700">
              <span className="font-black uppercase tracking-widest text-[10px] block">
                Reason
              </span>
              <p className="mt-1 font-semibold">{rejectionReason}</p>
            </div>
          ) : null}

          {!isBlocked ? (
            <div className="mt-5 rounded-2xl border border-brand-100 bg-brand-50/50 px-4 py-3.5 text-xs text-gray-700 flex items-start gap-3">
              <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0 text-brand-600" />
              <p className="font-semibold leading-relaxed">
                Approval usually takes less than 24 hours. Please return to
                Partner Login and sign in with your registered mobile number
                after admin approval.
              </p>
            </div>
          ) : null}

          <div className="mt-7 flex flex-col gap-3">
            <Link
              to="/delivery/auth"
              className="w-full py-3.5 bg-black text-white rounded-2xl text-xs font-black tracking-widest uppercase text-center hover:bg-brand-700 transition-colors"
            >
              Back To Partner Login
            </Link>
            <div className="flex gap-3">
              <Link
                to="/delivery/support"
                className="flex-1 py-3 rounded-2xl border border-gray-200 bg-gray-50 text-gray-700 text-xs font-bold text-center hover:bg-gray-100 transition-colors"
              >
                Partner Support
              </Link>
              <Link
                to="/delivery/auth"
                className="flex-1 py-3 rounded-2xl border border-gray-200 bg-gray-50 text-gray-700 text-xs font-bold text-center hover:bg-gray-100 transition-colors"
              >
                Go To Login Page
              </Link>
            </div>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

export default DeliveryApplicationPending;
