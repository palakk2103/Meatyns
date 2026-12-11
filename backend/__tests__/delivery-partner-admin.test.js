import { jest } from "@jest/globals";
import Delivery from "../app/models/delivery.js";
import Order from "../app/models/order.js";
import {
  createDeliveryPartner,
  setDeliveryPartnerActive,
  sendMessageToDeliveryPartner,
} from "../app/services/admin/deliveryPartnerService.js";

const details = { name: "Rider", phone: "9000000009", vehicleType: "bike" };

describe("admin delivery partner actions", () => {
  afterEach(() => jest.restoreAllMocks());

  test("a partner added by admin is approved", async () => {
    jest.spyOn(Delivery, "exists").mockResolvedValue(null);
    const create = jest.spyOn(Delivery, "create").mockResolvedValue({});
    await createDeliveryPartner(details, "a1");
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ isVerified: true, applicationStatus: "approved", phoneVerified: true }));
  });

  test("bad phone and duplicate phone are refused", async () => {
    await expect(createDeliveryPartner({ ...details, phone: "123" })).rejects.toMatchObject({ statusCode: 400 });
    jest.spyOn(Delivery, "exists").mockResolvedValue({ _id: "x" });
    await expect(createDeliveryPartner(details)).rejects.toMatchObject({ statusCode: 409 });
  });

  test("cannot deactivate a rider with an order in progress", async () => {
    jest.spyOn(Order, "exists").mockResolvedValue({ _id: "o1" });
    const update = jest.spyOn(Delivery, "findOneAndUpdate");
    await expect(setDeliveryPartnerActive("r1", false)).rejects.toMatchObject({ statusCode: 409 });
    expect(update).not.toHaveBeenCalled();
  });

  test("deactivating blocks the account; only a deactivated one is reactivated", async () => {
    jest.spyOn(Order, "exists").mockResolvedValue(null);
    const update = jest.spyOn(Delivery, "findOneAndUpdate").mockResolvedValue({});
    await setDeliveryPartnerActive("r1", false);
    expect(update.mock.calls[0][1].$set).toEqual({ isVerified: false, isOnline: false, applicationStatus: "deactivated" });
    await setDeliveryPartnerActive("r1", true);
    expect(update.mock.calls[1][0]).toEqual({ _id: "r1", applicationStatus: "deactivated" });
  });

  test("an empty message is refused", async () => {
    await expect(sendMessageToDeliveryPartner("r1", "  ")).rejects.toMatchObject({ statusCode: 400 });
  });
});
