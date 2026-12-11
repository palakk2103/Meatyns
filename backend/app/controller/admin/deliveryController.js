import Delivery from "../../models/delivery.js";
import Order from "../../models/order.js";
import handleResponse from "../../utils/helper.js";
import getPagination from "../../utils/pagination.js";
import { reviewDeliveryDocument } from "../../services/deliveryDocumentService.js";
import {
  createDeliveryPartner,
  updateDeliveryPartner,
  setDeliveryPartnerActive,
  sendMessageToDeliveryPartner,
} from "../../services/admin/deliveryPartnerService.js";

export const getDeliveryPartners = async (req, res) => {
  try {
    const { status, verified, search } = req.query;
    const query = {};

    if (status === "online") {
      query.isOnline = true;
    } else if (status === "offline") {
      query.isOnline = false;
    }

    if (status === "deactivated") {
      query.applicationStatus = "deactivated";
    } else if (verified === "true") {
      query.isVerified = true;
      query.applicationStatus = { $ne: "rejected" };
    } else if (verified === "false") {
      query.isVerified = false;
      query.applicationStatus = { $nin: ["rejected", "deactivated"] };
      query.phoneVerified = { $ne: false };
    }

    const trimmedSearch = String(search || "").trim();
    if (trimmedSearch) {
      const escaped = trimmedSearch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "i");
      query.$or = [
        { name: regex },
        { phone: regex },
        { email: regex },
      ];
    }

    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 200,
    });

    const [deliveryPartners, total] = await Promise.all([
      Delivery.find(query)
        .select("+aadharNumber +panNumber")
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Delivery.countDocuments(query),
    ]);

    return handleResponse(res, 200, "Delivery partners fetched successfully", {
      items: deliveryPartners,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const approveDeliveryPartner = async (req, res) => {
  try {
    const { id } = req.params;
    const rider = await Delivery.findByIdAndUpdate(
      id,
      {
        $set: {
          isVerified: true,
          applicationStatus: "approved",
          reviewedAt: new Date(),
          reviewedBy: req.user?.id || null,
          rejectionReason: null,
        },
      },
      { new: true },
    );

    if (!rider) {
      return handleResponse(res, 404, "Rider not found");
    }

    return handleResponse(res, 200, "Rider approved successfully", rider);
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const rejectDeliveryPartner = async (req, res) => {
  try {
    const { id } = req.params;
    const reason = String(req.body?.reason || "").trim();
    const rider = await Delivery.findByIdAndUpdate(
      id,
      {
        $set: {
          isVerified: false,
          isOnline: false,
          applicationStatus: "rejected",
          reviewedAt: new Date(),
          reviewedBy: req.user?.id || null,
          rejectionReason: reason,
        },
      },
      { new: true },
    );

    if (!rider) {
      return handleResponse(res, 404, "Rider not found");
    }

    return handleResponse(
      res,
      200,
      "Rider application rejected",
      rider,
    );
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};

export const reviewDeliveryPartnerDocument = async (req, res) => {
  try {
    const rider = await reviewDeliveryDocument({
      riderId: req.params.id,
      key: req.params.key,
      action: req.body?.action,
      reason: req.body?.reason,
    });
    return handleResponse(res, 200, "Document review saved", rider);
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

const partnerAction = (message, action) => async (req, res) => {
  try {
    return handleResponse(res, 200, message, await action(req));
  } catch (error) {
    return handleResponse(res, error.statusCode || 500, error.message);
  }
};

export const addDeliveryPartner = partnerAction("Delivery partner added", (req) =>
  createDeliveryPartner(req.body, req.user?.id),
);
export const editDeliveryPartner = partnerAction("Delivery partner updated", (req) =>
  updateDeliveryPartner(req.params.id, req.body),
);
export const changeDeliveryPartnerStatus = partnerAction("Delivery partner status updated", (req) =>
  setDeliveryPartnerActive(req.params.id, req.body?.active),
);
export const messageDeliveryPartner = partnerAction("Message sent", (req) =>
  sendMessageToDeliveryPartner(req.params.id, req.body?.message),
);

export const getActiveFleet = async (req, res) => {
  try {
    const { page, limit, skip } = getPagination(req, {
      defaultLimit: 25,
      maxLimit: 200,
    });

    const query = {
      deliveryBoy: { $ne: null },
      status: {
        $in: ["confirmed", "packed", "shipped", "out_for_delivery"],
      },
    };

    const [activeOrders, total] = await Promise.all([
      Order.find(query)
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limit)
        .populate("deliveryBoy", "name phone profileImage vehicleType")
        .populate("seller", "shopName address name")
        .populate("customer", "name phone")
        .lean(),
      Order.countDocuments(query),
    ]);

    const fleetData = activeOrders.map((order) => ({
      id: order.orderId,
      status:
        order.status === "out_for_delivery"
          ? "On the Way"
          : order.status === "packed"
            ? "At Pickup"
            : order.status === "shipped"
              ? "In Transit"
              : "Assigned",
      deliveryBoy: {
        name: order.deliveryBoy?.name || "Unknown",
        phone: order.deliveryBoy?.phone || "N/A",
        id: order.deliveryBoy?._id || "N/A",
        vehicle: order.deliveryBoy?.vehicleType || "N/A",
        image:
          order.deliveryBoy?.profileImage ||
          "https://via.placeholder.com/200",
      },
      seller: {
        name: order.seller?.shopName || order.seller?.name || "Unknown",
      },
      customer: {
        name: order.customer?.name || "Guest",
        phone: order.customer?.phone || "N/A",
      },
      lastUpdate: order.updatedAt,
    }));

    return handleResponse(res, 200, "Active fleet fetched successfully", {
      items: fleetData,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit) || 1,
    });
  } catch (error) {
    return handleResponse(res, 500, error.message);
  }
};
