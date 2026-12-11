import Delivery from "../../models/delivery.js";
import Order from "../../models/order.js";
import Notification from "../../models/notification.js";

const VEHICLE_TYPES = ["bike", "scooter", "cycle"];
const ACTIVE_ORDER_STATUSES = ["confirmed", "packed", "shipped", "out_for_delivery"];

function fail(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function readDetails(input = {}) {
  const details = {
    name: String(input.name || "").trim(),
    phone: String(input.phone || "").trim(),
    vehicleType: String(input.vehicleType || "").trim().toLowerCase(),
    vehicleNumber: String(input.vehicleNumber || "").trim(),
    currentArea: String(input.currentArea || "").trim(),
  };
  if (details.name.length < 2) throw fail(400, "Enter the delivery partner's name");
  if (!/^\d{10}$/.test(details.phone)) throw fail(400, "Phone number must be 10 digits");
  if (!VEHICLE_TYPES.includes(details.vehicleType)) throw fail(400, "Select a vehicle type");
  return details;
}

async function assertPhoneFree(phone, ownId) {
  const query = ownId ? { phone, _id: { $ne: ownId } } : { phone };
  if (await Delivery.exists(query)) {
    throw fail(409, "Another delivery partner already uses this phone number");
  }
}

/** A partner added by the admin is approved at once and logs in with OTP. */
export async function createDeliveryPartner(input, adminId) {
  const details = readDetails(input);
  await assertPhoneFree(details.phone);
  return Delivery.create({
    ...details,
    isVerified: true,
    phoneVerified: true,
    applicationStatus: "approved",
    isOnline: false,
    reviewedAt: new Date(),
    reviewedBy: adminId || null,
  });
}

export async function updateDeliveryPartner(id, input) {
  const details = readDetails(input);
  await assertPhoneFree(details.phone, id);
  const rider = await Delivery.findByIdAndUpdate(id, { $set: details }, { new: true, runValidators: true });
  if (!rider) throw fail(404, "Delivery partner not found");
  return rider;
}

/**
 * Deactivation blocks login and new orders but keeps the record, so payments
 * and order history stay intact. It can be undone.
 */
export async function setDeliveryPartnerActive(id, active) {
  if (typeof active !== "boolean") throw fail(400, "active must be true or false");

  if (!active) {
    const busy = await Order.exists({ deliveryBoy: id, status: { $in: ACTIVE_ORDER_STATUSES } });
    if (busy) {
      throw fail(409, "This delivery partner has an order in progress. Reassign or finish it first.");
    }
  }

  const from = active
    ? { _id: id, applicationStatus: "deactivated" }
    : { _id: id, isVerified: true };
  const rider = await Delivery.findOneAndUpdate(
    from,
    {
      $set: active
        ? { isVerified: true, applicationStatus: "approved" }
        : { isVerified: false, isOnline: false, applicationStatus: "deactivated" },
    },
    { new: true },
  );
  if (!rider) {
    throw fail(404, active ? "No deactivated delivery partner found" : "No active delivery partner found");
  }
  return rider;
}

export async function sendMessageToDeliveryPartner(id, text) {
  const message = String(text || "").trim();
  if (!message) throw fail(400, "Write a message first");
  if (message.length > 500) throw fail(400, "Message can be at most 500 characters");
  if (!(await Delivery.exists({ _id: id }))) throw fail(404, "Delivery partner not found");

  await Notification.create({
    recipient: id,
    recipientModel: "Delivery",
    role: "delivery",
    type: "alert",
    title: "Message from Meatyns admin",
    message,
  });
}
