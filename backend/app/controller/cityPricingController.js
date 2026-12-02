import { handleResponse } from "../utils/helper.js";
import {
  getCityPricingOverview,
  setCityPrice,
  resetProductToCityPrice,
} from "../services/cityPricingService.js";

/* GET /api/admin/city-pricing */
export const getCityPricing = async (req, res) => {
  try {
    const data = await getCityPricingOverview();
    return handleResponse(res, 200, "City pricing fetched", data);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

/*
 * PUT /api/admin/city-pricing
 * body: { productName, city, price, salePrice?, variants?: [{ name, price, salePrice? }] }
 */
export const saveCityPrice = async (req, res) => {
  try {
    const { productName, city, price, salePrice, variants } = req.body || {};
    const result = await setCityPrice({
      productName,
      city,
      price,
      salePrice,
      variants,
      adminId: req.user?.id || null,
    });
    const note = result.skippedOverrides
      ? ` (${result.skippedOverrides} store${result.skippedOverrides === 1 ? " has" : "s have"} its own price and kept it)`
      : "";
    return handleResponse(
      res,
      200,
      `Price saved for ${result.updated} store${result.updated === 1 ? "" : "s"}${note}`,
      result,
    );
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

/* POST /api/products/:id/reset-city-price  — drop a store's own price */
export const resetToCityPrice = async (req, res) => {
  try {
    const { product, cityPriceFound } = await resetProductToCityPrice(req.params.id);
    return handleResponse(
      res,
      200,
      cityPriceFound
        ? "Store now follows the city price"
        : "Store price unlocked (no city price saved yet; current price kept)",
      { _id: product._id, price: product.price, salePrice: product.salePrice, priceOverride: product.priceOverride },
    );
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};
