import { jest } from "@jest/globals";
import Delivery from "../app/models/delivery.js";
import Notification from "../app/models/notification.js";
import {
  reviewDeliveryDocument,
  reuploadDeliveryDocument,
} from "../app/services/deliveryDocumentService.js";

const rider = { _id: "r1", name: "Rider" };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

describe("delivery document review", () => {
  let update;
  let notify;
  beforeEach(() => {
    update = jest.spyOn(Delivery, "findOneAndUpdate").mockResolvedValue(rider);
    notify = jest.spyOn(Notification, "create").mockResolvedValue({});
  });
  afterEach(() => jest.restoreAllMocks());

  test("reject needs a reason", async () => {
    await expect(reviewDeliveryDocument({ riderId: "r1", key: "pan", action: "reject", reason: " " })).rejects.toMatchObject({ statusCode: 400 });
    expect(update).not.toHaveBeenCalled();
  });

  test("unknown document keys are refused", async () => {
    await expect(reviewDeliveryDocument({ riderId: "r1", key: "__proto__", action: "approve" })).rejects.toMatchObject({ statusCode: 400 });
  });

  test("reject stores the reason and tells the rider", async () => {
    await reviewDeliveryDocument({ riderId: "r1", key: "pan", action: "reject", reason: "Blurry photo" });
    expect(update.mock.calls[0][0]).toEqual({ _id: "r1", isVerified: true });
    expect(update.mock.calls[0][1].$set["documentReviews.pan"]).toMatchObject({ status: "rejected", reason: "Blurry photo" });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ recipientModel: "Delivery", message: expect.stringContaining("Blurry photo") }));
  });

  test("approve only applies to a re-uploaded or rejected document", async () => {
    await reviewDeliveryDocument({ riderId: "r1", key: "aadhar", action: "approve" });
    expect(update.mock.calls[0][0]["documentReviews.aadhar.status"]).toEqual({ $in: ["pending", "rejected"] });
  });

  test("re-upload is refused unless that document was rejected", async () => {
    jest.spyOn(Delivery, "exists").mockResolvedValue(null);
    await expect(reuploadDeliveryDocument({ riderId: "r1", key: "pan", file: { buffer: PNG } })).rejects.toMatchObject({ statusCode: 400 });
    expect(update).not.toHaveBeenCalled();
  });

  test("re-upload refuses unsupported files", async () => {
    await expect(reuploadDeliveryDocument({ riderId: "r1", key: "pan", file: { buffer: Buffer.from("<svg>not allowed</svg>") } })).rejects.toMatchObject({ statusCode: 400 });
  });
});
