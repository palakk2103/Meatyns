import Delivery from "../models/delivery.js";
import Admin from "../models/admin.js";
import Notification from "../models/notification.js";
import { uploadToCloudinary } from "./mediaService.js";
import { detectImageType } from "./localImageStorage.js";

export const DELIVERY_DOCUMENTS = Object.freeze({
  aadhar: "Aadhar Card (Front)",
  aadharBack: "Aadhar Card (Back)",
  pan: "PAN Card",
  drivingLicense: "Driving License (Front)",
  drivingLicenseBack: "Driving License (Back)",
  bankPassbook: "Bank Passbook",
});

function fail(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function assertDocumentKey(key) {
  if (!Object.hasOwn(DELIVERY_DOCUMENTS, key)) throw fail(400, "Unknown document type");
}

// A failed notification must not undo a review or an upload that was already saved.
async function safeNotify(rows) {
  try {
    await Notification.create(rows);
  } catch (error) {
    console.warn("[DeliveryDocument] Notification failed:", error.message);
  }
}

/**
 * Admin rejects one document of an approved rider (with a reason), or approves
 * a re-uploaded one. Pending applications are accepted or rejected as a whole.
 */
export async function reviewDeliveryDocument({ riderId, key, action, reason }) {
  assertDocumentKey(key);
  if (!["approve", "reject"].includes(action)) throw fail(400, "Action must be approve or reject");
  const cleanReason = String(reason || "").trim().slice(0, 300);
  if (action === "reject" && cleanReason.length < 3) {
    throw fail(400, "Enter a reason so the delivery partner knows what to fix");
  }

  const filter = { _id: riderId, isVerified: true };
  if (action === "approve") {
    filter[`documentReviews.${key}.status`] = { $in: ["pending", "rejected"] };
  }
  const rider = await Delivery.findOneAndUpdate(
    filter,
    {
      $set: {
        [`documentReviews.${key}`]: {
          status: action === "approve" ? "approved" : "rejected",
          reason: action === "reject" ? cleanReason : "",
          updatedAt: new Date(),
        },
      },
    },
    { new: true },
  );
  if (!rider) throw fail(404, "No approved delivery partner with this document to review");

  const title = DELIVERY_DOCUMENTS[key];
  await safeNotify({
    recipient: rider._id,
    recipientModel: "Delivery",
    role: "delivery",
    type: "alert",
    title: action === "approve" ? `${title} approved` : `${title} rejected`,
    message:
      action === "approve"
        ? `Your new ${title} has been verified.`
        : `Your ${title} was rejected: ${cleanReason}. Please upload it again.`,
    data: { link: "/delivery/profile/documents" },
  });
  return rider;
}

/** Rider replaces a rejected document; it then waits for admin approval. */
export async function reuploadDeliveryDocument({ riderId, key, file }) {
  assertDocumentKey(key);
  if (!file?.buffer) throw fail(400, "Choose a file to upload");
  if (!detectImageType(file.buffer)) {
    throw fail(400, "Please upload a JPG, PNG, WebP or PDF file");
  }

  const rejected = { _id: riderId, [`documentReviews.${key}.status`]: "rejected" };
  if (!(await Delivery.exists(rejected))) {
    throw fail(400, "Only a rejected document can be uploaded again");
  }

  const url = await uploadToCloudinary(file.buffer, "delivery/documents");
  const rider = await Delivery.findOneAndUpdate(
    rejected,
    {
      $set: {
        [`documents.${key}`]: url,
        [`documentReviews.${key}`]: { status: "pending", reason: "", updatedAt: new Date() },
      },
    },
    { new: true },
  );
  if (!rider) throw fail(400, "Only a rejected document can be uploaded again");

  const admins = await Admin.find({}).select("_id").lean();
  if (admins.length) {
    await safeNotify(
      admins.map((admin) => ({
        recipient: admin._id,
        recipientModel: "Admin",
        role: "admin",
        type: "alert",
        title: "Document uploaded again",
        message: `${rider.name} uploaded a new ${DELIVERY_DOCUMENTS[key]}. Please check it.`,
        data: { link: "/admin/delivery-boys/active" },
      })),
    );
  }
  return rider;
}
