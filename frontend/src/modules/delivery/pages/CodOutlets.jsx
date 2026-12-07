import React from "react";
import { CheckCircle2, Clock, MapPin, Phone, RotateCw, Store, AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import Card from "@/shared/components/ui/Card";
import Button from "@/shared/components/ui/Button";
import { codOutletsApi } from "../services/codOutletsApi";
import { deliveryApi } from "../services/deliveryApi";
import { openRazorpayCheckout } from "@shared/utils/razorpayCheckout";

const RUPEE = "₹";
const fmt = (n) => `${RUPEE}${Number(n || 0).toLocaleString("en-IN")}`;

function mapsLink(seller) {
  if (seller.lat != null && seller.lng != null) {
    return `https://www.google.com/maps/dir/?api=1&destination=${seller.lat},${seller.lng}`;
  }
  if (seller.address) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(seller.address)}`;
  }
  return null;
}

/**
 * Rider: COD cash can be settled two ways —
 *   - pay the admin online (all of it, or one outlet's part), or
 *   - when there is no online money, give the cash to the order's outlet.
 * Shows, per outlet, what is still due, what is waiting for the outlet to
 * confirm, and which outlets are fully clear.
 */
const CodOutlets = () => {
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(null);
  const [data, setData] = React.useState({ totals: {}, outlets: [] });
  const [payAmount, setPayAmount] = React.useState("");

  const load = React.useCallback(async () => {
    try {
      setLoading(true);
      const res = await codOutletsApi.getOutlets();
      const next = res.data?.result || { totals: {}, outlets: [] };
      setData(next);
      setPayAmount(next.totals?.dueAmount > 0 ? String(next.totals.dueAmount) : "");
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to load COD cash");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    load();
  }, [load]);

  const handover = async (outlet) => {
    const ok = window.confirm(
      `Did you give ${fmt(outlet.dueAmount)} cash to ${outlet.seller.name}? The outlet will be asked to confirm.`,
    );
    if (!ok) return;
    try {
      setBusy(outlet.seller.id);
      await codOutletsApi.handover(outlet.seller.id);
      toast.success("Sent to the outlet for confirmation");
      await load();
    } catch (error) {
      toast.error(error?.response?.data?.message || "Could not record the handover");
    } finally {
      setBusy(null);
    }
  };

  /** Pay the admin online: `seller` set = only that outlet's orders. */
  const payOnline = async (amount, seller = null) => {
    const value = Number(amount || 0);
    if (!(value > 0)) {
      toast.error("Enter an amount to pay");
      return;
    }
    const key = seller ? `pay-${seller.id}` : "pay-all";
    try {
      setBusy(key);
      const res = await deliveryApi.createCodPayment({ amount: value, sellerId: seller?.id || undefined });
      const order = res.data?.result || {};
      if (order.alreadyPaid) {
        // An earlier checkout was paid but not confirmed at the time.
        toast.success(`Earlier payment of ${fmt(order.totalSubmitted)} found and applied. Check the amounts again.`);
        return;
      }
      const response = await openRazorpayCheckout({
        key: order.key,
        gatewayOrderId: order.gatewayOrderId,
        amountPaise: order.amountPaise,
        currency: order.currency,
        description: seller ? `COD cash for ${seller.name}` : "COD cash payment to admin",
      });
      const verifyRes = await deliveryApi.verifyCodPayment(response);
      const result = verifyRes.data?.result || {};
      toast.success(`Paid ${fmt(result.totalSubmitted)} to admin`);
      if (Number(result.unsettledAmount) > 0) {
        toast.warning(`${fmt(result.unsettledAmount)} extra was paid. Admin will refund it.`);
      }
    } catch (error) {
      if (error?.cancelled) toast.info("Payment cancelled");
      else
        toast.error(
          error?.response?.data?.message ||
            error?.message ||
            "Payment not confirmed yet. It will update automatically.",
        );
    } finally {
      setBusy(null);
      await load();
    }
  };

  const totals = data.totals || {};
  const outlets = Array.isArray(data.outlets) ? data.outlets : [];
  const pending = outlets.filter((o) => o.dueAmount > 0 || o.waitingAmount > 0 || o.disputedAmount > 0);
  const clear = outlets.filter((o) => !(o.dueAmount > 0 || o.waitingAmount > 0 || o.disputedAmount > 0));

  return (
    <div className="bg-gray-50/50 min-h-screen pb-24">
      <div className="bg-white shadow-sm p-6 sticky top-0 z-30">
        <div className="flex justify-between items-center">
          <div>
            <h1 className="ds-h2 text-gray-900">COD Cash</h1>
            <p className="text-xs text-gray-500 mt-1">Pay the admin online, or give each outlet the cash of its orders.</p>
          </div>
          <Button variant="ghost" size="icon" disabled={loading} onClick={load} aria-label="Refresh">
            <RotateCw size={18} className={loading ? "animate-spin text-gray-400" : "text-gray-600"} />
          </Button>
        </div>
      </div>

      <div className="p-4 space-y-4 max-w-lg mx-auto">
        <Card className="p-5">
          <p className="text-xs font-bold text-gray-500 uppercase tracking-wide">COD cash to clear</p>
          <p className="text-3xl font-extrabold text-gray-900 mt-1">{fmt(totals.dueAmount)}</p>
          <div className="grid grid-cols-2 gap-3 mt-4">
            <div className="rounded-xl bg-amber-50 border border-amber-100 p-3">
              <p className="text-[11px] font-bold text-amber-700 uppercase">Waiting for outlet</p>
              <p className="text-lg font-bold text-gray-900">{fmt(totals.waitingAmount)}</p>
            </div>
            <div className="rounded-xl bg-red-50 border border-red-100 p-3">
              <p className="text-[11px] font-bold text-red-700 uppercase">With admin (dispute)</p>
              <p className="text-lg font-bold text-gray-900">{fmt(totals.disputedAmount)}</p>
            </div>
          </div>
          <p className="text-xs text-gray-500 mt-3">
            Your delivery earning is already kept out of these amounts.
          </p>

          {totals.dueAmount > 0 && (
            <div className="mt-4 rounded-xl bg-orange-50 border border-orange-100 p-4">
              <p className="text-[11px] font-bold text-orange-700 uppercase">Pay admin online</p>
              <div className="mt-2 flex items-center gap-3">
                <div className="flex-1 flex items-center gap-2 rounded-xl border border-orange-200 bg-white px-3 py-2">
                  <span className="font-bold text-gray-900">{RUPEE}</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    disabled={!!busy}
                    className="w-full bg-transparent outline-none font-bold text-gray-900"
                  />
                </div>
                <Button onClick={() => payOnline(payAmount)} disabled={!!busy || !(Number(payAmount) > 0)} className="shrink-0">
                  {busy === "pay-all" ? "Paying..." : "Pay Online"}
                </Button>
              </div>
              <p className="text-xs text-gray-600 mt-2">
                No online money? Give the cash to each outlet below instead.
              </p>
            </div>
          )}
        </Card>

        {!loading && pending.length === 0 && (
          <div className="rounded-xl border border-dashed border-gray-200 p-6 text-center text-sm text-gray-500">
            Nothing to hand over right now.
          </div>
        )}

        {pending.map((o) => {
          const link = mapsLink(o.seller);
          return (
            <Card key={o.seller.id} className="p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="p-2 rounded-xl bg-orange-50 text-orange-600 shrink-0">
                    <Store size={20} />
                  </div>
                  <div className="min-w-0">
                    <p className="font-bold text-gray-900 truncate">{o.seller.name}</p>
                    {o.seller.address && <p className="text-xs text-gray-500 mt-0.5">{o.seller.address}</p>}
                    <div className="flex gap-3 mt-1.5">
                      {link && (
                        <a href={link} target="_blank" rel="noreferrer" className="text-xs font-semibold text-orange-600 inline-flex items-center gap-1">
                          <MapPin size={12} /> Directions
                        </a>
                      )}
                      {o.seller.phone && (
                        <a href={`tel:${o.seller.phone}`} className="text-xs font-semibold text-orange-600 inline-flex items-center gap-1">
                          <Phone size={12} /> Call
                        </a>
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-[11px] font-bold text-gray-500 uppercase">To give</p>
                  <p className="text-xl font-extrabold text-gray-900">{fmt(o.dueAmount)}</p>
                </div>
              </div>

              {o.dueOrders.length > 0 && (
                <div className="mt-4 space-y-1.5">
                  {o.dueOrders.map((row) => (
                    <div key={row.orderId} className="flex justify-between text-sm">
                      <span className="text-gray-600">Order #{row.orderId}</span>
                      <span className="font-semibold text-gray-900">{fmt(row.amount)}</span>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 gap-2 mt-3">
                    <Button variant="outline" disabled={!!busy} onClick={() => payOnline(o.dueAmount, o.seller)}>
                      {busy === `pay-${o.seller.id}` ? "Paying..." : "Pay admin online"}
                    </Button>
                    <Button disabled={!!busy} onClick={() => handover(o)}>
                      {busy === o.seller.id ? "Sending..." : "Gave cash to outlet"}
                    </Button>
                  </div>
                </div>
              )}

              {o.waiting.map((h) => (
                <div key={h.handoverId} className="mt-3 rounded-xl bg-amber-50 border border-amber-100 p-3 flex items-center gap-2 text-sm text-amber-800">
                  <Clock size={16} className="shrink-0" />
                  <span>
                    {fmt(h.amount)} ({h.orders.length} order{h.orders.length > 1 ? "s" : ""}) waiting for the outlet to confirm
                  </span>
                </div>
              ))}

              {o.disputed.map((h) => (
                <div key={h.handoverId} className="mt-3 rounded-xl bg-red-50 border border-red-100 p-3 flex items-start gap-2 text-sm text-red-800">
                  <AlertTriangle size={16} className="shrink-0 mt-0.5" />
                  <span>
                    Outlet says it did not get {fmt(h.amount)}
                    {h.disputeReason ? ` ("${h.disputeReason}")` : ""}. Admin will decide.
                  </span>
                </div>
              ))}
            </Card>
          );
        })}

        {clear.length > 0 && (
          <Card className="p-5">
            <h3 className="font-bold text-gray-900 mb-3">All clear</h3>
            <div className="space-y-2">
              {clear.map((o) => (
                <div key={o.seller.id} className="flex items-center justify-between text-sm">
                  <span className="inline-flex items-center gap-2 text-gray-700">
                    <CheckCircle2 size={16} className="text-green-600" /> {o.seller.name}
                  </span>
                  <span className="text-gray-500">{fmt(o.handedOverAmount)} given</span>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
};

export default CodOutlets;
