import Seller from "../models/seller.js";
import Admin from "../models/admin.js";
import handleResponse from "../utils/helper.js";
import logger from "../services/logger.js";
import { normalizeCity } from "../services/categoryCityService.js";
import {
  getCityPaymentConfig,
  listCityPaymentConfigs,
  setCityPaymentConfig,
} from "../services/cityPaymentConfigService.js";

const fail = (res, err) => handleResponse(res, err.statusCode || 500, err.message);

async function actorFor(req) {
  const { id, role } = req.user || {};
  if (role === "seller") {
    const seller = await Seller.findById(id).select("city shopName name").lean();
    return { role, id, name: seller?.shopName || seller?.name, sellerCity: seller?.city || "" };
  }
  const admin = role === "admin" ? await Admin.findById(id).select("name").lean() : null;
  return { role, id, name: admin?.name || "Admin" };
}

function savedMessage(result) {
  if (!result.codEnabled) return `COD turned off for ${result.label}`;
  return result.codMaxKg
    ? `COD on for ${result.label}, up to ${result.codMaxKg} kg per order`
    : `COD on for ${result.label}, no weight limit`;
}

/* ---------- Admin: all cities ---------- */

export const adminListCityPayment = async (req, res) => {
  try {
    return handleResponse(res, 200, "City COD rules", await listCityPaymentConfigs());
  } catch (err) {
    return fail(res, err);
  }
};

export const adminUpdateCityPayment = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const result = await setCityPaymentConfig(req.params.city, req.body || {}, actor);
    logger.info("City COD rules changed", { city: result.city, codEnabled: result.codEnabled, codMaxKg: result.codMaxKg, by: "admin", actorId: actor.id });
    return handleResponse(res, 200, savedMessage(result), result);
  } catch (err) {
    return fail(res, err);
  }
};

/* ---------- Seller: own city only ---------- */

export const sellerGetCityPayment = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const city = normalizeCity(actor.sellerCity);
    const config = city ? await getCityPaymentConfig(actor.sellerCity) : null;
    return handleResponse(res, 200, "City COD rules", { city: config, cityMissing: !city });
  } catch (err) {
    return fail(res, err);
  }
};

export const sellerUpdateCityPayment = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const result = await setCityPaymentConfig(actor.sellerCity, req.body || {}, actor);
    logger.info("City COD rules changed", { city: result.city, codEnabled: result.codEnabled, codMaxKg: result.codMaxKg, by: "seller", actorId: actor.id });
    return handleResponse(res, 200, savedMessage(result), result);
  } catch (err) {
    return fail(res, err);
  }
};
