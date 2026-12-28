import mongoose from "mongoose";

/**
 * Server-side record of a seller's persistent login (refresh session).
 * Only a SHA-256 hash of the opaque refresh token is stored; the raw token
 * lives solely in an HttpOnly cookie on the seller's browser.
 */
const sellerSessionSchema = new mongoose.Schema(
  {
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Seller",
      required: true,
      index: true,
    },
    tokenHash: { type: String, required: true, unique: true, select: false },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: Date.now },
    userAgent: { type: String, default: "" },
    ipAddress: { type: String, default: "" },
  },
  { timestamps: true },
);

// Auto-purge expired sessions.
sellerSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.SellerSession ||
  mongoose.model("SellerSession", sellerSessionSchema);
