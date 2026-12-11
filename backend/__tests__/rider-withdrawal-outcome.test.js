import { jest } from "@jest/globals";
import Transaction from "../app/models/transaction.js";
import Notification from "../app/models/notification.js";
import { updateWithdrawalStatusById } from "../app/services/admin/walletAdminService.js";

const riderRequest = (status) => ({
  _id: "t1",
  user: { _id: "r1", name: "Rider" },
  userModel: "Delivery",
  type: "Withdrawal",
  amount: -250,
  status,
  save: jest.fn(),
});

describe("rider withdrawal outcome", () => {
  let create;
  beforeEach(() => {
    create = jest.spyOn(Notification, "create").mockResolvedValue({});
  });
  afterEach(() => jest.restoreAllMocks());

  const found = (doc) =>
    jest.spyOn(Transaction, "findById").mockReturnValue({ populate: async () => doc });

  test("rejection notifies the rider that the money is back in their balance", async () => {
    found(riderRequest("Pending"));
    await updateWithdrawalStatusById({ id: "t1", status: "Failed", reason: "Wrong IFSC" });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: "r1",
        recipientModel: "Delivery",
        role: "delivery",
        message: expect.stringContaining("Wrong IFSC. The amount has been returned to your available balance."),
      }),
    );
  });

  test("approval without a UTR sends no empty bank reference", async () => {
    found(riderRequest("Pending"));
    await updateWithdrawalStatusById({ id: "t1", status: "Settled" });
    expect(create.mock.calls[0][0].message).toBe("Your withdrawal of ₹250 has been paid to your bank account.");
  });

  test("a finalized request cannot be changed again", async () => {
    const doc = riderRequest("Settled");
    found(doc);
    await expect(updateWithdrawalStatusById({ id: "t1", status: "Failed" })).rejects.toThrow("already finalized");
    expect(doc.save).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
});
