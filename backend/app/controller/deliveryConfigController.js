import Order from "../models/order.js";
import Seller from "../models/seller.js";
import Admin from "../models/admin.js";
import handleResponse from "../utils/helper.js";
import logger from "../services/logger.js";
import { normalizeCity } from "../services/categoryCityService.js";
import { orderMatchQueryFromRouteParam } from "../utils/orderLookup.js";
import {
  getCityDeliveryConfig,
  listCityDeliveryConfigs,
  setCityDeliveryConfig,
} from "../services/thirdPartyDelivery/cityDeliveryConfigService.js";
import { listProviders } from "../services/thirdPartyDelivery/providers.js";
import {
  getDelhiveryToken,
  isDelhiveryConfigured,
  verifyDelhiveryWebhookKey,
} from "../services/thirdPartyDelivery/delhiveryClient.js";
import {
  applyProviderUpdate,
  dispatchThirdPartyOrder,
  refreshThirdPartyOrder,
} from "../services/thirdPartyDelivery/thirdPartyDispatchService.js";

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

/* ---------- Admin: all cities ---------- */

export const adminListCityDelivery = async (req, res) => {
  try {
    return handleResponse(res, 200, "City delivery settings", await listCityDeliveryConfigs());
  } catch (err) {
    return fail(res, err);
  }
};

export const adminUpdateCityDelivery = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const result = await setCityDeliveryConfig(req.params.city, req.body || {}, actor);
    logger.info("City delivery method changed", { city: result.city, mode: result.mode, provider: result.provider, by: "admin", actorId: actor.id });
    return handleResponse(res, 200, `Delivery method for ${result.label} saved`, result);
  } catch (err) {
    return fail(res, err);
  }
};

/** Checks the server's provider keys by requesting a token (sandbox unless switched). */
export const adminTestProvider = async (req, res) => {
  try {
    if (req.params.provider !== "delhivery") return handleResponse(res, 404, "Unknown provider");
    if (!isDelhiveryConfigured()) return handleResponse(res, 400, "Delhivery API keys are not configured on the server");
    await getDelhiveryToken({ force: true });
    const info = listProviders().find((p) => p.key === "delhivery");
    return handleResponse(res, 200, `Connected to Delhivery (${info.environment})`, info);
  } catch (err) {
    return handleResponse(res, 502, err.message);
  }
};

/* ---------- Seller: own city only ---------- */

export const sellerGetCityDelivery = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const city = normalizeCity(actor.sellerCity);
    const config = city ? await getCityDeliveryConfig(actor.sellerCity) : null;
    return handleResponse(res, 200, "City delivery setting", {
      city: config,
      cityMissing: !city,
      providers: listProviders(),
    });
  } catch (err) {
    return fail(res, err);
  }
};

export const sellerUpdateCityDelivery = async (req, res) => {
  try {
    const actor = await actorFor(req);
    const result = await setCityDeliveryConfig(actor.sellerCity, req.body || {}, actor);
    logger.info("City delivery method changed", { city: result.city, mode: result.mode, provider: result.provider, by: "seller", actorId: actor.id });
    return handleResponse(res, 200, `Delivery method for ${result.label} saved`, result);
  } catch (err) {
    return fail(res, err);
  }
};

/* ---------- Third-party order actions (admin, or the order's seller) ---------- */

async function loadOrderForActor(req) {
  const key = orderMatchQueryFromRouteParam(req.params.orderId);
  if (!key) return null;
  const order = await Order.findOne(key).select("orderId seller deliveryFulfillment workflowStatus").lean();
  if (!order) return null;
  if (req.user.role === "seller" && String(order.seller) !== String(req.user.id)) return "FORBIDDEN";
  return order;
}

export const retryThirdPartyDispatch = async (req, res) => {
  try {
    const order = await loadOrderForActor(req);
    if (!order) return handleResponse(res, 404, "Order not found");
    if (order === "FORBIDDEN") return handleResponse(res, 403, "Access denied");
    if (order.deliveryFulfillment?.mode !== "THIRD_PARTY") {
      return handleResponse(res, 400, "This order is delivered by our own delivery team");
    }
    if (order.deliveryFulfillment?.providerOrderId) {
      return handleResponse(res, 409, "This order is already with the delivery partner");
    }
    // Only admin may re-send an order whose earlier create timed out
    // (Delhivery may already have it — admin checks their dashboard first).
    const manual = req.user.role === "admin";
    if (order.deliveryFulfillment?.needsManualCheck && !manual) {
      return handleResponse(res, 409, "The last request to the partner timed out. Admin must check and retry.");
    }
    const result = await dispatchThirdPartyOrder(order.orderId, { source: "admin", manual });
    if (!result.dispatched) {
      const msg =
        result.reason === "NOT_CLAIMABLE"
          ? "Order can't be sent now (already being sent, or not waiting for delivery)"
          : result.error || result.reason;
      return handleResponse(res, 409, msg, result);
    }
    return handleResponse(res, 200, "Order sent to delivery partner", result);
  } catch (err) {
    return fail(res, err);
  }
};

export const refreshThirdPartyStatus = async (req, res) => {
  try {
    const order = await loadOrderForActor(req);
    if (!order) return handleResponse(res, 404, "Order not found");
    if (order === "FORBIDDEN") return handleResponse(res, 403, "Access denied");
    if (!order.deliveryFulfillment?.providerOrderId) {
      return handleResponse(res, 400, "Order has not been sent to the delivery partner yet");
    }
    const result = await refreshThirdPartyOrder(order._id, { source: "admin" });
    const fresh = await Order.findById(order._id).select("orderId workflowStatus status deliveryFulfillment").lean();
    return handleResponse(res, 200, "Status refreshed", { result, order: fresh });
  } catch (err) {
    return fail(res, err);
  }
};

/* ---------- Delhivery webhook (public, X-Api-Key) ---------- */

export const delhiveryWebhook = async (req, res) => {
  if (!verifyDelhiveryWebhookKey(req.headers["x-api-key"])) {
    logger.warn("Delhivery webhook rejected: bad X-Api-Key", { ip: req.ip });
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }
  try {
    const body = req.body || {};
    const data = body.data && typeof body.data === "object" ? body.data : body;
    const result = await applyProviderUpdate(data, { source: "webhook" });
    if (!result.applied) {
      logger.info("Delhivery webhook not applied", { providerOrderId: data?.orderId, reason: result.reason, fulfilmentStatus: data?.fulfilmentStatus });
    }
    return res.status(200).json({ success: true, applied: Boolean(result.applied) });
  } catch (err) {
    // 500 so Delhivery retries; the poller also covers missed updates.
    logger.error("Delhivery webhook processing failed", { error: err.message });
    return res.status(500).json({ success: false });
  }
};
