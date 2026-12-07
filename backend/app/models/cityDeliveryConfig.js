import mongoose from "mongoose";

/**
 * How orders of one city are delivered.
 *
 * One row per city (lower-cased seller city, same key as CityPrice and
 * category city limits). A city without a row uses OWN delivery, which is
 * how every city worked before this setting existed.
 *
 *   mode = OWN          -> order is broadcast to our own delivery partners
 *   mode = THIRD_PARTY  -> order is handed to `provider` (e.g. "delhivery")
 *
 * The value is read when an order is created and copied onto the order
 * (order.deliveryFulfillment), so changing it only affects new orders.
 */
export const CITY_DELIVERY_MODES = Object.freeze({
  OWN: "OWN",
  THIRD_PARTY: "THIRD_PARTY",
});

const changeSchema = new mongoose.Schema(
  {
    mode: String,
    provider: String,
    vehicleMode: String,
    byRole: String,
    byId: mongoose.Schema.Types.ObjectId,
    byName: String,
    at: { type: Date, default: Date.now },
  },
  { _id: false },
);

const cityDeliveryConfigSchema = new mongoose.Schema(
  {
    city: { type: String, required: true, trim: true, lowercase: true, unique: true },
    cityLabel: { type: String, trim: true, default: "" },
    mode: {
      type: String,
      enum: Object.values(CITY_DELIVERY_MODES),
      default: CITY_DELIVERY_MODES.OWN,
    },
    provider: { type: String, trim: true, default: null },
    vehicleMode: { type: String, trim: true, default: null },
    updatedByRole: String,
    updatedById: mongoose.Schema.Types.ObjectId,
    updatedByName: String,
    // Last 50 changes, newest last.
    history: { type: [changeSchema], default: [] },
  },
  { timestamps: true },
);

export default mongoose.model("CityDeliveryConfig", cityDeliveryConfigSchema);
