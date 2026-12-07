import { jest } from "@jest/globals";

const emitNotificationEvent = jest.fn();
const deleteMany = jest.fn();
const insertMany = jest.fn();

jest.unstable_mockModule("../app/modules/notifications/notification.emitter.js", () => ({
  emitNotificationEvent,
  default: { emitNotificationEvent },
}));
jest.unstable_mockModule("../app/services/deliveryNearbyService.js", () => ({
  getDeliveryPartnerIdsWithinSellerRadius: async () => ["r1", "r2"],
  getDeliveryPartnerIdsWithinCustomerRadius: async () => [],
  listAssignableRiders: async () => [],
}));
jest.unstable_mockModule("../app/models/notification.js", () => ({
  default: { deleteMany, insertMany },
}));

const { emitDeliveryBroadcastForSeller } = await import("../app/services/orderSocketEmitter.js");
const sellerId = "507f1f77bcf86cd799439011";
const lastPush = () => emitNotificationEvent.mock.calls.at(-1)[1];

describe("rider offer push", () => {
  beforeEach(() => jest.clearAllMocks());

  test("first round pushes everyone nearby", async () => {
    await emitDeliveryBroadcastForSeller(sellerId, { orderId: "O1" });
    expect(lastPush()).toMatchObject({ deliveryIds: ["r1", "r2"], messageId: "rider-offer:O1:1" });
    expect(deleteMany).not.toHaveBeenCalled();
  });

  test("a later round pushes again with its own key, not to riders who rejected", async () => {
    await emitDeliveryBroadcastForSeller(sellerId, { orderId: "O1", retryAttempt: 2 }, { skipPushFor: ["r1"] });
    expect(lastPush()).toMatchObject({ deliveryIds: ["r2"], messageId: "rider-offer:O1:2" });
    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(insertMany).not.toHaveBeenCalled();
  });

  test("no push when every nearby rider rejected", async () => {
    await emitDeliveryBroadcastForSeller(sellerId, { orderId: "O1", retryAttempt: 3 }, { skipPushFor: ["r1", "r2"] });
    expect(emitNotificationEvent).not.toHaveBeenCalled();
  });
});
