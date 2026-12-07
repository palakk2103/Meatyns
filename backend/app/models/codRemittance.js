import mongoose from "mongoose";

/**
 * One online (Razorpay) payment a delivery partner makes to hand over the
 * COD cash they collected. Cash is only marked as handed over (reconciled on
 * the orders) once Razorpay confirms this payment — never on a button press.
 */
export const COD_REMITTANCE_STATUS = Object.freeze({
  CREATED: "CREATED", // Razorpay order made, rider has not paid yet
  SETTLING: "SETTLING", // payment confirmed, orders being reconciled
  SETTLED: "SETTLED", // orders reconciled
  NEEDS_REVIEW: "NEEDS_REVIEW", // paid more than was pending: admin must refund the extra
  FAILED: "FAILED",
});

const codRemittanceSchema = new mongoose.Schema(
  {
    deliveryBoy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Delivery",
      required: true,
      index: true,
    },
    // Set when the rider paid one outlet's orders only; null = all outlets.
    seller: { type: mongoose.Schema.Types.ObjectId, ref: "Seller", default: null },
    amount: { type: Number, required: true, min: 1 }, // rupees
    gatewayName: { type: String, default: "RAZORPAY" },
    gatewayOrderId: { type: String, required: true, unique: true },
    gatewayPaymentId: { type: String, default: null, index: true },
    status: {
      type: String,
      enum: Object.values(COD_REMITTANCE_STATUS),
      default: COD_REMITTANCE_STATUS.CREATED,
      index: true,
    },
    settledAmount: { type: Number, default: 0 },
    unsettledAmount: { type: Number, default: 0 }, // paid but no pending COD left for it
    settledOrders: [
      {
        _id: false,
        orderId: String,
        amount: Number,
      },
    ],
    confirmedBy: { type: String, default: null }, // "client_verify" | "webhook" | "recheck"
    settledAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
  },
  { timestamps: true },
);

export default mongoose.model("CodRemittance", codRemittanceSchema);
