import React, { useState } from "react";
import { Truck, ExternalLink, RefreshCw, RotateCcw, Phone, AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

const STATUS_TEXT = {
  NOT_SENT: "Waiting for store to mark Packed",
  CREATING: "Sending to partner…",
  CREATED: "Partner is finding a rider",
  ASSIGNED: "Partner rider assigned",
  AT_PICKUP: "Partner rider at store",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered by partner",
  CANCELLED: "Partner order cancelled",
  FAILED: "Could not send to partner",
  PROVIDER_CANCELLED: "Partner cancelled — send again",
};

const PROVIDER_LABEL = { delhivery: "Delhivery" };

export const isThirdPartyOrder = (order) => order?.deliveryFulfillment?.mode === "THIRD_PARTY";

/**
 * Third-party (Delhivery) delivery details of one order, for admin / seller.
 * onRetry / onRefresh are optional async callbacks (buttons hidden without them).
 */
const ThirdPartyDeliveryPanel = ({ order, onRetry, onRefresh, isAdmin = false }) => {
  const [busy, setBusy] = useState(null);
  const df = order?.deliveryFulfillment;
  if (!df || df.mode !== "THIRD_PARTY") return null;

  const provider = PROVIDER_LABEL[df.provider] || df.provider || "Partner";
  const bad = ["FAILED", "PROVIDER_CANCELLED"].includes(df.status);
  const canRetry =
    onRetry && !df.providerOrderId && bad && order.workflowStatus === "DELIVERY_SEARCH" && (isAdmin || !df.needsManualCheck);

  const run = async (kind, fn) => {
    setBusy(kind);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={cn("rounded-2xl border p-4", bad ? "border-rose-200 bg-rose-50" : "border-violet-200 bg-violet-50")}>
      <div className="flex flex-wrap items-center gap-2">
        <Truck size={16} className="text-violet-700" />
        <span className="text-sm font-black text-slate-900">Delivered by {provider}</span>
        {df.environment === "sandbox" && (
          <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">TEST MODE</span>
        )}
        <span
          className={cn(
            "ml-auto rounded-full px-2 py-0.5 text-[11px] font-bold",
            bad ? "bg-rose-200 text-rose-900" : "bg-violet-200 text-violet-900",
          )}
        >
          {STATUS_TEXT[df.status] || df.status || "—"}
        </span>
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
        {df.providerOrderId && (
          <div>
            <dt className="inline text-slate-500">{provider} order: </dt>
            <dd className="inline font-mono font-semibold">{df.providerOrderId}</dd>
          </div>
        )}
        {df.vehicleMode && (
          <div>
            <dt className="inline text-slate-500">Vehicle: </dt>
            <dd className="inline font-semibold">{df.vehicleMode}</dd>
          </div>
        )}
        {df.estimatedFare != null && (
          <div>
            <dt className="inline text-slate-500">Partner fare (est.): </dt>
            <dd className="inline font-semibold">₹{df.estimatedFare}</dd>
          </div>
        )}
        {df.partner?.name && (
          <div>
            <dt className="inline text-slate-500">Rider: </dt>
            <dd className="inline font-semibold">
              {df.partner.name}
              {df.partner.vehicleNumber ? ` · ${df.partner.vehicleNumber}` : ""}
            </dd>
          </div>
        )}
        {df.lastSyncedAt && (
          <div>
            <dt className="inline text-slate-500">Last update: </dt>
            <dd className="inline">{new Date(df.lastSyncedAt).toLocaleTimeString()}</dd>
          </div>
        )}
      </dl>

      {df.lastError && (bad || isAdmin) && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-rose-800">
          <AlertTriangle size={13} className="mt-0.5 shrink-0" /> {df.lastError}
        </p>
      )}
      {df.needsManualCheck && (
        <p className="mt-1 text-xs font-semibold text-rose-800">
          The last request timed out. Check the {provider} dashboard for order {order.orderId} before sending it again
          {isAdmin ? "." : " (admin only)."}
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {df.trackingUrl && (
          <a
            href={df.trackingUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-violet-800 border border-violet-200"
          >
            <ExternalLink size={12} /> Live tracking
          </a>
        )}
        {df.partner?.phone && (
          <a
            href={`tel:${df.partner.phone}`}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-slate-700 border border-slate-200"
          >
            <Phone size={12} /> Call rider
          </a>
        )}
        {onRefresh && df.providerOrderId && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("refresh", onRefresh)}
            className="inline-flex items-center gap-1 rounded-lg bg-white px-3 py-1.5 text-xs font-bold text-slate-700 border border-slate-200 disabled:opacity-50"
          >
            <RefreshCw size={12} className={busy === "refresh" ? "animate-spin" : ""} /> Refresh status
          </button>
        )}
        {canRetry && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("retry", onRetry)}
            className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
          >
            <RotateCcw size={12} /> Send to {provider} again
          </button>
        )}
      </div>
    </div>
  );
};

export default ThirdPartyDeliveryPanel;
