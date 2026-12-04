/**
 * Resolve a delivery partner's admin-approval state consistently.
 * Preserves compatibility for legacy verified riders created before
 * `applicationStatus` existed.
 */
export function getDeliveryApprovalState(delivery) {
  if (!delivery) {
    return {
      applicationStatus: "pending",
      isApproved: false,
      rejectionReason: "",
    };
  }

  const rawStatus = delivery.applicationStatus;
  const applicationStatus =
    rawStatus && rawStatus !== "pending"
      ? rawStatus
      : delivery.isVerified
        ? "approved"
        : "pending";

  const isApproved =
    delivery.isVerified === true && applicationStatus === "approved";

  return {
    applicationStatus,
    isApproved,
    rejectionReason: delivery.rejectionReason || "",
  };
}
