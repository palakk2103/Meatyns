import React from "react";
import { cn } from "@/lib/utils";

/**
 * ON/OFF switch for product and variant availability.
 * Shows "ON"/"OFF" next to it so the state is clear without colour.
 */
const AvailabilitySwitch = ({ checked, onChange, disabled = false, busy = false, size = "md", label }) => {
  const small = size === "sm";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled || busy}
      onClick={() => onChange?.(!checked)}
      className={cn(
        "inline-flex items-center gap-2 select-none",
        disabled || busy ? "cursor-not-allowed opacity-60" : "cursor-pointer",
      )}
    >
      <span
        className={cn(
          "flex items-center rounded-full p-0.5 transition-colors duration-200",
          small ? "w-9 h-5" : "w-11 h-6",
          checked ? "bg-emerald-500" : "bg-slate-300",
        )}
      >
        <span
          className={cn(
            "bg-white rounded-full shadow transform transition-transform duration-200",
            small ? "w-4 h-4" : "w-5 h-5",
            checked ? (small ? "translate-x-4" : "translate-x-5") : "translate-x-0",
          )}
        />
      </span>
      <span
        className={cn(
          "font-bold tabular-nums",
          small ? "text-[10px] w-6" : "text-xs w-7",
          checked ? "text-emerald-700" : "text-slate-500",
        )}
      >
        {busy ? "…" : checked ? "ON" : "OFF"}
      </span>
    </button>
  );
};

export default AvailabilitySwitch;
