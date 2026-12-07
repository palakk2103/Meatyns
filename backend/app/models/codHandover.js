import mongoose from "mongoose";

/**
 * A delivery partner handing the COD cash of one outlet's orders to that
 * outlet (seller). The cash stays on the rider until the seller confirms.
 */
export const COD_HANDOVER_STATUS = Object.freeze({
  PENDING_SELLER: "PENDING_SELLER", // rider says handed over, seller has not answered
  CONFIRMED: "CONFIRMED", // seller confirmed receipt: cash is now with the seller
  DISPUTED: "DISPUTED", // seller says not received: admin decides
  CANCELLED: "CANCELLED", // admin ruled the cash is still with the rider
});

const codHandoverSchema = new mongoose.Schema(
  {
    deliveryBoy: { type: mongoose.Schema.Types.ObjectId, ref: "Delivery", required: true, index: true },
    seller: { type: mongoose.Schema.Types.ObjectId, ref: "Seller", required: true, index: true },
    orders: [
      {
        _id: false,
        order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
        orderId: String,
        amount: Number,
      },
    ],
    amount: { type: Number, required: true, min: 0 },
    status: {
      type: String,
      enum: Object.values(COD_HANDOVER_STATUS),
      default: COD_HANDOVER_STATUS.PENDING_SELLER,
      index: true,
    },
    confirmedAt: { type: Date, default: null },
    disputedAt: { type: Date, default: null },
    disputeReason: { type: String, default: "" },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, default: null },
    resolutionNote: { type: String, default: "" },
  },
  { timestamps: true },
);

codHandoverSchema.index({ seller: 1, status: 1, createdAt: -1 });
codHandoverSchema.index({ deliveryBoy: 1, status: 1, createdAt: -1 });

export default mongoose.model("CodHandover", codHandoverSchema);
