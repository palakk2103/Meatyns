/** Load Razorpay Checkout once and open it; resolves with the checkout response. */
export function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Razorpay"));
    document.body.appendChild(script);
  });
}

/**
 * Open checkout for a server-made Razorpay order.
 * Resolves with { razorpay_order_id, razorpay_payment_id, razorpay_signature };
 * rejects with an Error whose `cancelled` is true when the user closes it.
 */
export async function openRazorpayCheckout({ key, gatewayOrderId, amountPaise, currency = "INR", description, prefill, color = "#EA580C" }) {
  await loadRazorpay();
  return new Promise((resolve, reject) => {
    const rzp = new window.Razorpay({
      key: key || import.meta.env.VITE_RAZORPAY_KEY_ID || "",
      amount: amountPaise,
      currency,
      order_id: gatewayOrderId,
      name: "Meatyns",
      description,
      prefill,
      theme: { color },
      handler: (response) => resolve(response),
      modal: {
        ondismiss: () => {
          const err = new Error("Payment cancelled");
          err.cancelled = true;
          reject(err);
        },
      },
    });
    rzp.on("payment.failed", (resp) => {
      reject(new Error(resp?.error?.description || "Payment failed. Please try again."));
    });
    rzp.open();
  });
}
