import mongoose from "mongoose";

/**
 * Cash-on-delivery rules of one city.
 *
 * One row per city (lower-cased seller city, same key as CityDeliveryConfig).
 * A city without a row allows COD with no weight limit, which is how every
 * city worked before this setting existed.
 *
 *   codEnabled = false  -> customers of this city see only online payment
 *   codMaxKg   = N      -> a COD order may weigh at most N kg; heavier carts
 *                          must be paid online. null/0 = no limit.
 *
 * Admin can change any city; a seller only the city of their own store.
 * Checked at checkout preview (to hide COD) and again when the order is placed.
 */
const changeSchema = new mongoose.Schema(
  {
    codEnabled: Boolean,
    codMaxKg: Number,
    byRole: String,
    byId: mongoose.Schema.Types.ObjectId,
    byName: String,
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const cityPaymentConfigSchema = new mongoose.Schema(
  {
    city: { type: String, required: true, trim: true, lowercase: true, unique: true },
    cityLabel: { type: String, trim: true, default: "" },
    codEnabled: { type: Boolean, default: true },
    codMaxKg: { type: Number, default: null, min: 0 },
    updatedByRole: String,
    updatedById: mongoose.Schema.Types.ObjectId,
    updatedByName: String,
    // Last 50 changes, newest last.
    history: { type: [changeSchema], default: [] },
  },
  { timestamps: true },
);

export default mongoose.model("CityPaymentConfig", cityPaymentConfigSchema);
