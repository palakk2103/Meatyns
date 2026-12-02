import mongoose from "mongoose";

/**
 * The price admin set for one catalogue product in one city.
 *
 * Each store keeps its own copy of every product (see catalogSyncService), so
 * this record is the "source" the copies are priced from: saving it re-prices
 * every store in that city (except stores given their own price, i.e.
 * product.priceOverride = true), and new stores in the city start with it.
 */
const variantPriceSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 0 },
    salePrice: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const cityPriceSchema = new mongoose.Schema(
  {
    // Lower-cased, trimmed product name: how store copies are matched.
    catalogKey: { type: String, required: true, trim: true },
    productName: { type: String, trim: true, default: "" },
    // Lower-cased, trimmed seller city.
    city: { type: String, required: true, trim: true },
    cityLabel: { type: String, trim: true, default: "" },
    price: { type: Number, required: true, min: 0 },
    salePrice: { type: Number, default: 0, min: 0 },
    variants: { type: [variantPriceSchema], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", default: null },
  },
  { timestamps: true },
);

cityPriceSchema.index({ catalogKey: 1, city: 1 }, { unique: true });

export default mongoose.model("CityPrice", cityPriceSchema);
