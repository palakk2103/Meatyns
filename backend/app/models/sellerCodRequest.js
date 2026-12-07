import mongoose from "mongoose";

/**
 * Admin asks a seller to pay the admin's share of the COD cash the seller
 * holds. The seller pays it online (Razorpay); the admin can also record a
 * payment received outside the app.
 */
export const SELLER_COD_REQUEST_STATUS = Object.freeze({
  REQUESTED: "REQUESTED",
  PAYING: "PAYING", // payment confirmed, being applied to orders
  PAID: "PAID",
  CANCELLED: "CANCELLED",
});

const sellerCodRequestSchema = new mongoose.Schema(
  {
    seller: { type: mongoose.Schema.Types.ObjectId, ref: "Seller", required: true, index: true },
    amount: { type: Number, required: true, min: 1 }, // rupees
    note: { type: String, default: "" },
    status: {
      type: String,
      enum: Object.values(SELLER_COD_REQUEST_STATUS),
      default: SELLER_COD_REQUEST_STATUS.REQUESTED,
      index: true,
    },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    // Latest Razorpay order made for this request (a new one per attempt).
    gatewayOrderId: { type: String, default: null, index: true },
    gatewayOrderIds: { type: [String], default: [] },
    gatewayPaymentId: { type: String, default: null },
    paidVia: { type: String, default: null }, // "razorpay" | "offline"
    paidAt: { type: Date, default: null },
    paidOrders: [{ _id: false, orderId: String, amount: Number }],
    cancelledAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
  },
  { timestamps: true },
);

export default mongoose.model("SellerCodRequest", sellerCodRequestSchema);
