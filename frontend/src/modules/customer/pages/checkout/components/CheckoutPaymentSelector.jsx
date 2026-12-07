import React from "react";
import { Wallet } from "lucide-react";
import { motion } from "framer-motion";

/**
 * CheckoutPaymentSelector
 *
 * Props:
 *   paymentMethods  – array of { id, label, icon, sublabel }
 *   selectedPayment – string id of the currently selected method
 *   onSelectPayment – (id) => void
 *   useWallet       – boolean
 *   onToggleWallet  – () => void
 *   walletBalance   – number (0 means wallet section is hidden)
 *   walletAmountToUse – number
 *   codNotice       – why Cash on Delivery is hidden (city COD rules), or null
 */
const CheckoutPaymentSelector = React.memo(function CheckoutPaymentSelector({
  paymentMethods,
  selectedPayment,
  onSelectPayment,
  useWallet,
  onToggleWallet,
  walletBalance,
  walletAmountToUse,
  codNotice = null,
}) {
  return (
    <>
      {/* Wallet Section */}
      {walletBalance > 0 && (
        <motion.div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100 overflow-hidden relative">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <div className="h-8 w-8 rounded-full bg-[#FDCE04]/20 flex items-center justify-center">
                <Wallet size={16} className="text-[#1A1A1A]" />
              </div>
              <div>
                <h3 className="font-black text-slate-800 text-sm tracking-tight uppercase">
                  Use Wallet Balance
                </h3>
                <p className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">
                  Available: ₹{walletBalance}
                </p>
              </div>
            </div>
            <button
              onClick={onToggleWallet}
              className={`w-12 h-6 rounded-full transition-all duration-300 relative flex items-center px-1 ${
                useWallet ? "bg-[#FDCE04]" : "bg-slate-200"
              }`}>
              <motion.div
                animate={{ x: useWallet ? 24 : 0 }}
                className="h-4 w-4 rounded-full bg-black shadow-sm"
              />
            </button>
          </div>
          {useWallet && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              className="pt-2 border-t border-slate-50 mt-2 space-y-1.5">
              <div className="flex justify-between items-center bg-[#FFFDF0] p-2 rounded-xl border border-[#FDCE04]/30">
                <span className="text-[11px] font-bold text-slate-600 uppercase">
                  Amount to be used
                </span>
                <span className="text-[13px] font-black text-[#1A1A1A]">
                  ₹{walletAmountToUse}
                </span>
              </div>
              <p className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 px-2 py-1 rounded-lg">
                💡 Max 25% of total wallet balance (₹{Math.floor((walletBalance || 0) * 0.25)}) usable per purchase. Remaining ₹{Math.max(0, (walletBalance || 0) - walletAmountToUse)} saved for next orders!
              </p>
            </motion.div>
          )}
        </motion.div>
      )}

      {/* Payment Method */}
      <motion.div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-100">
        <h3 className="font-black text-slate-800 mb-4 uppercase text-sm tracking-widest">
          Payment Method
        </h3>
        <div className="space-y-2">
          {paymentMethods.map((method) => {
            const Icon = method.icon;
            return (
              <button
                key={method.id}
                onClick={() => onSelectPayment(method.id)}
                className={`w-full p-3 rounded-xl border-2 transition-all flex items-center gap-3 ${
                  selectedPayment === method.id
                    ? "border-[#FDCE04] bg-[#FFFDF0]"
                    : "border-slate-200 bg-white hover:border-slate-300"
                }`}>
                <div
                  className={`h-10 w-10 rounded-full flex items-center justify-center ${
                    selectedPayment === method.id ? "bg-[#FDCE04] text-[#1A1A1A]" : "bg-slate-100 text-slate-600"
                  }`}>
                  <Icon
                    size={18}
                    className={
                      selectedPayment === method.id ? "text-[#1A1A1A]" : "text-slate-600"
                    }
                  />
                </div>
                <div className="flex-1 text-left">
                  <p
                    className={`font-bold text-sm ${
                      selectedPayment === method.id ? "text-[#1A1A1A]" : "text-slate-800"
                    }`}>
                    {method.label}
                  </p>
                  <p className="text-xs text-slate-500">{method.sublabel}</p>
                </div>
                <div
                  className={`h-5 w-5 rounded-full border-2 flex items-center justify-center ${
                    selectedPayment === method.id ? "border-[#FDCE04]" : "border-slate-300"
                  }`}>
                  {selectedPayment === method.id && (
                    <div className="h-3 w-3 rounded-full bg-[#FDCE04]" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
        {codNotice && (
          <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
            {codNotice}
          </p>
        )}
      </motion.div>
    </>
  );
});

export default CheckoutPaymentSelector;
