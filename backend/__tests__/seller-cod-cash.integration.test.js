/**
 * COD cash: rider -> outlet (seller) -> admin share on request, against a
 * REAL local MongoDB (transactions need a replica set).
 *
 * Skipped unless SCOD_IT_MONGO_URI is set; refuses anything but localhost and
 * needs Firebase env blank, so it can never touch live data:
 *
 *   SCOD_IT_MONGO_URI="mongodb://127.0.0.1:27999/scod_it?replicaSet=rs0" \
 *   FIREBASE_SERVICE_ACCOUNT= FIREBASE_DATABASE_URL= \
 *   npm test -- seller-cod-cash.integration
 */
import { jest } from "@jest/globals";
import crypto from "crypto";
import mongoose from "mongoose";

const URI = process.env.SCOD_IT_MONGO_URI || "";
const run = URI ? describe : describe.skip;
jest.setTimeout(60000);

let Order, Seller, User, Delivery, Wallet, Payout, CodHandover, SellerCodRequest;
let svc, settlement, finance;
let sellerA, sellerB, customer, rider;
let seq = 0;

async function deliveredCodOrder(seller) {
  seq += 1;
  const o = new Order({
    orderId: `ORD-SCOD-${Date.now()}-${seq}`,
    customer: customer._id,
    seller: seller._id,
    deliveryBoy: rider._id,
    items: [{ product: new mongoose.Types.ObjectId(), name: "Mutton", quantity: 1, price: 920 }],
    address: { name: "C", phone: "9000000001", address: "Flat 1", city: "Pune", location: { lat: 18.52, lng: 73.85 } },
    paymentMode: "COD",
    paymentStatus: "PENDING_CASH_COLLECTION",
    payment: { method: "cash", status: "pending" },
    pricing: { subtotal: 920, deliveryFee: 80, total: 1000 },
    status: "delivered",
    orderStatus: "delivered",
    deliveredAt: new Date(),
  });
  o.paymentBreakdown.grandTotal = 1000;
  o.paymentBreakdown.productSubtotal = 920;
  o.paymentBreakdown.deliveryFeeCharged = 80;
  o.paymentBreakdown.sellerPayoutTotal = 800;
  o.paymentBreakdown.adminProductCommissionTotal = 120;
  o.paymentBreakdown.riderPayoutTotal = 50;
  o.paymentBreakdown.platformTotalEarning = 150;
  await o.save();
  // Real delivered-settlement path: queues seller/rider payouts, collects COD on the rider.
  await settlement.applyDeliveredSettlement(o, o.orderId);
  return Order.findById(o._id).lean();
}

const cashInHand = async (ownerType, ownerId) =>
  (await Wallet.findOne({ ownerType, ownerId }).lean())?.cashInHand || 0;
const adminAvailable = async () =>
  (await Wallet.findOne({ ownerType: "ADMIN", ownerId: null }).lean())?.availableBalance || 0;
const outletOf = (res, seller) => res.outlets.find((o) => o.seller.id === String(seller._id));

run("Seller COD cash (local MongoDB)", () => {
  let A1, A2, B1;

  beforeAll(async () => {
    if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URI)) {
      throw new Error("Refusing to run: SCOD_IT_MONGO_URI must be a localhost MongoDB");
    }
    if (process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_DATABASE_URL) {
      throw new Error("Refusing to run: blank FIREBASE_SERVICE_ACCOUNT and FIREBASE_DATABASE_URL");
    }
    process.env.RAZORPAY_KEY_SECRET = "test-secret";
    await mongoose.connect(URI);
    await mongoose.connection.db.dropDatabase();

    Order = (await import("../app/models/order.js")).default;
    Seller = (await import("../app/models/seller.js")).default;
    User = (await import("../app/models/customer.js")).default;
    Delivery = (await import("../app/models/delivery.js")).default;
    Wallet = (await import("../app/models/wallet.js")).default;
    Payout = (await import("../app/models/payout.js")).default;
    CodHandover = (await import("../app/models/codHandover.js")).default;
    SellerCodRequest = (await import("../app/models/sellerCodRequest.js")).default;
    svc = await import("../app/services/finance/sellerCodService.js");
    settlement = await import("../app/services/orderSettlement.js");
    finance = await import("../app/services/finance/orderFinanceService.js");
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));

    const loc = { type: "Point", coordinates: [73.85, 18.52] };
    const base = { password: "x", isVerified: true, isActive: true, applicationStatus: "approved", location: loc, address: "Shop 1", state: "MH", pincode: "411001", city: "Pune" };
    sellerA = await Seller.create({ ...base, name: "A", email: "a@t.test", phone: "9100000011", shopName: "Outlet A" });
    sellerB = await Seller.create({ ...base, name: "B", email: "b@t.test", phone: "9100000012", shopName: "Outlet B" });
    customer = await User.create({ name: "C", phone: "9000000001" });
    rider = await Delivery.create({ name: "Rider", phone: "9200000011", isVerified: true });
    const Admin = (await import("../app/models/admin.js")).default;
    await Admin.create({ name: "Boss", email: "boss@t.test", password: "Passw0rd!x", role: "super_admin" });

    A1 = await deliveredCodOrder(sellerA);
    A2 = await deliveredCodOrder(sellerA);
    B1 = await deliveredCodOrder(sellerB);
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  test("delivery leaves the cash (minus rider payout) on the rider and queues seller payouts", async () => {
    expect(A1.paymentBreakdown.codPendingAmount).toBe(950);
    expect(await cashInHand("DELIVERY_PARTNER", rider._id)).toBe(2850);
    const p = await Payout.findOne({ relatedOrderIds: A1._id, payoutType: "SELLER" }).lean();
    expect(p.status).toBe("PENDING");
    expect(p.amount).toBe(800);
  });

  test("rider sees what each outlet is owed", async () => {
    const res = await svc.getRiderCodByOutlet(rider._id);
    expect(outletOf(res, sellerA).dueAmount).toBe(1900);
    expect(outletOf(res, sellerA).dueOrders).toHaveLength(2);
    expect(outletOf(res, sellerB).dueAmount).toBe(950);
    expect(res.totals.dueAmount).toBe(2850);
  });

  test("handover waits for the outlet; cash stays on the rider until it confirms", async () => {
    const h = await svc.createHandover({ deliveryBoyId: rider._id, sellerId: sellerA._id });
    expect(h.amount).toBe(1900);
    await expect(svc.createHandover({ deliveryBoyId: rider._id, sellerId: sellerA._id })).rejects.toThrow(/Nothing is due/);

    const res = await svc.getRiderCodByOutlet(rider._id);
    expect(outletOf(res, sellerA).dueAmount).toBe(0);
    expect(outletOf(res, sellerA).waitingAmount).toBe(1900);
    expect(await cashInHand("DELIVERY_PARTNER", rider._id)).toBe(2850);

    // Another outlet cannot confirm it.
    await expect(svc.confirmHandover({ sellerId: sellerB._id, handoverId: h._id })).rejects.toThrow(/not waiting/);
  });

  test("outlet confirms: cash moves to it, its own share is not paid out again", async () => {
    const h = await CodHandover.findOne({ seller: sellerA._id }).lean();
    const done = await svc.confirmHandover({ sellerId: sellerA._id, handoverId: h._id });
    expect(done.status).toBe("CONFIRMED");
    await expect(svc.confirmHandover({ sellerId: sellerA._id, handoverId: h._id })).rejects.toThrow(/not waiting/);

    expect(await cashInHand("DELIVERY_PARTNER", rider._id)).toBe(950);
    expect(await cashInHand("SELLER", sellerA._id)).toBe(300);

    const a1 = await Order.findById(A1._id).lean();
    expect(a1.codSellerSettlement).toMatchObject({ status: "WITH_SELLER", cashAmount: 950, sellerShare: 800, adminShare: 150, adminSharePaid: 0, sellerPayoutCancelled: true });
    expect(a1.paymentBreakdown.codPendingAmount).toBe(0);
    expect(a1.settlementStatus.sellerPayout).toBe("COMPLETED");
    const p = await Payout.findOne({ relatedOrderIds: A1._id, payoutType: "SELLER" }).lean();
    expect(p.status).toBe("CANCELLED");
    // The return-window release must not queue a new payout for it.
    expect(await finance.releaseHeldSellerPayout(A1._id)).toBeNull();

    const s = await svc.getSellerCodSummary(sellerA._id);
    expect(s.totals).toMatchObject({ cashReceived: 1900, sellerShare: 1600, adminShare: 300, adminPaid: 0, adminDue: 300 });
    expect(s.orders).toHaveLength(2);

    const res = await svc.getRiderCodByOutlet(rider._id);
    expect(outletOf(res, sellerA)).toMatchObject({ dueAmount: 0, waitingAmount: 0, handedOverAmount: 1900 });
  });

  test("dispute: admin can send the cash back to the rider, then accept a second handover", async () => {
    const h = await svc.createHandover({ deliveryBoyId: rider._id, sellerId: sellerB._id });
    await svc.disputeHandover({ sellerId: sellerB._id, handoverId: h._id, reason: "Rider did not come" });
    expect((await Order.findById(B1._id).lean()).codSellerSettlement.status).toBe("DISPUTED");
    expect((await svc.listCodDisputes())).toHaveLength(1);

    await svc.resolveCodDispute({ handoverId: h._id, decision: "WITH_RIDER", note: "checked" });
    expect((await Order.findById(B1._id).lean()).codSellerSettlement).toBeUndefined();
    expect(outletOf(await svc.getRiderCodByOutlet(rider._id), sellerB).dueAmount).toBe(950);

    const h2 = await svc.createHandover({ deliveryBoyId: rider._id, sellerId: sellerB._id });
    await svc.disputeHandover({ sellerId: sellerB._id, handoverId: h2._id, reason: "short" });
    await svc.resolveCodDispute({ handoverId: h2._id, decision: "SELLER_RECEIVED" });
    expect((await Order.findById(B1._id).lean()).codSellerSettlement.status).toBe("WITH_SELLER");
    expect(await cashInHand("DELIVERY_PARTNER", rider._id)).toBe(0);
  });

  test("admin overview per outlet", async () => {
    const ov = await svc.getAdminSellerCodOverview();
    const a = ov.items.find((i) => i.sellerId === String(sellerA._id));
    const b = ov.items.find((i) => i.sellerId === String(sellerB._id));
    expect(a).toMatchObject({ withRiders: 0, cashWithSeller: 1900, sellerShare: 1600, adminShare: 300, adminDue: 300 });
    expect(b).toMatchObject({ cashWithSeller: 950, adminDue: 150 });
    expect(ov.totals.adminDue).toBe(450);
  });

  test("admin request, paid outside the app, applied oldest order first, only once", async () => {
    await expect(svc.createSellerCodRequest({ sellerId: sellerA._id, amount: 301 })).rejects.toThrow(/Only/);
    const r = await svc.createSellerCodRequest({ sellerId: sellerA._id, amount: 200, note: "Week 1" });
    await expect(svc.createSellerCodRequest({ sellerId: sellerA._id })).rejects.toThrow(/already has an open/);

    const before = await adminAvailable();
    const paid = await svc.markSellerCodRequestPaidOffline({ requestId: r.requestId });
    expect(paid.status).toBe("PAID");
    expect(paid.paidOrders).toEqual([
      { orderId: A1.orderId, amount: 150 },
      { orderId: A2.orderId, amount: 50 },
    ]);
    await svc.markSellerCodRequestPaidOffline({ requestId: r.requestId }); // repeat: no double credit
    expect(await adminAvailable()).toBe(before + 200);
    expect(await cashInHand("SELLER", sellerA._id)).toBe(100);
    expect((await svc.getSellerCodSummary(sellerA._id)).totals.adminDue).toBe(100);
  });

  test("online payment: bad signature refused; webhook applies it once", async () => {
    const r = await svc.createSellerCodRequest({ sellerId: sellerA._id }); // full due = 100
    expect(r.amount).toBe(100);
    await SellerCodRequest.updateOne(
      { _id: r.requestId },
      { $set: { gatewayOrderId: "order_TEST1" }, $push: { gatewayOrderIds: "order_TEST1" } },
    );

    await expect(
      svc.verifySellerCodPayment({ sellerId: sellerA._id, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_1", razorpay_signature: "bad" }),
    ).rejects.toThrow(/verification failed/);
    // Another seller cannot verify this order.
    const goodSig = crypto.createHmac("sha256", "test-secret").update("order_TEST1|pay_1").digest("hex");
    await expect(
      svc.verifySellerCodPayment({ sellerId: sellerB._id, razorpay_order_id: "order_TEST1", razorpay_payment_id: "pay_1", razorpay_signature: goodSig }),
    ).rejects.toThrow(/not found/);

    const before = await adminAvailable();
    expect(await svc.handleSellerCodWebhook({ gatewayOrderId: "order_TEST1", gatewayPaymentId: "pay_1", captured: true })).toBe(true);
    expect(await svc.handleSellerCodWebhook({ gatewayOrderId: "order_TEST1", gatewayPaymentId: "pay_1", captured: true })).toBe(true);
    expect(await adminAvailable()).toBe(before + 100);
    expect(await svc.handleSellerCodWebhook({ gatewayOrderId: "order_OTHER", captured: true })).toBe(false);

    const s = await svc.getSellerCodSummary(sellerA._id);
    expect(s.totals.adminDue).toBe(0);
    expect(await cashInHand("SELLER", sellerA._id)).toBe(0);
    await expect(svc.createSellerCodRequest({ sellerId: sellerA._id })).rejects.toThrow(/no COD amount due/);
  });

  test("COD: rider keeps the payout from the cash, so no rider payout is queued and it is not withdrawable", async () => {
    for (const o of [A1, A2, B1]) {
      expect(await Payout.countDocuments({ relatedOrderIds: o._id, payoutType: "DELIVERY_PARTNER" })).toBe(0);
      expect((await Order.findById(o._id).lean()).settlementStatus.riderPayout).toBe("COMPLETED");
    }
    const Transaction = (await import("../app/models/transaction.js")).default;
    const earnings = await import("../app/services/delivery/deliveryEarningsService.js");
    // An online-order earning is withdrawable; COD earnings and cash rows are not.
    await Transaction.create({ user: rider._id, userModel: "Delivery", type: "Delivery Earning", amount: 40, status: "Settled", reference: `DEL-ERN-ONLINE-${Date.now()}` });
    const bal = await earnings.getRiderWithdrawableBalance(rider._id);
    expect(bal.keptFromCodCash).toBe(150);
    expect(bal.withdrawableBalance).toBe(40);
  });

  test("paying the admin online skips orders being handed to an outlet; can pay one outlet only", async () => {
    const remit = await import("../app/services/finance/codRemittanceService.js");
    const CodRemittance = (await import("../app/models/codRemittance.js")).default;
    const A3 = await deliveredCodOrder(sellerA);
    const B2 = await deliveredCodOrder(sellerB);
    const B3 = await deliveredCodOrder(sellerB);
    expect(await remit.getRiderPendingCodTotal(rider._id)).toBe(2850);

    // B's cash is on its way to the outlet: the admin can no longer take it.
    await svc.createHandover({ deliveryBoyId: rider._id, sellerId: sellerB._id });
    expect(await remit.getRiderPendingCodTotal(rider._id)).toBe(950);
    await expect(
      remit.settleRiderCodCash({ deliveryBoyId: rider._id, amount: 951, source: "t", method: "t", reference: `T-${Date.now()}` }),
    ).rejects.toThrow(/Only/);

    // Rider pays only outlet A's part online (webhook-confirmed).
    await CodRemittance.create({ deliveryBoy: rider._id, seller: sellerA._id, amount: 950, gatewayOrderId: "order_RIDER_A" });
    const done = await remit.settleConfirmedCodRemittance({ gatewayOrderId: "order_RIDER_A", gatewayPaymentId: "pay_r1", confirmedBy: "webhook" });
    expect(done.status).toBe("SETTLED");
    const adminNote = await mongoose.connection.db.collection("notifications").findOne({ title: "COD cash paid online" });
    expect(adminNote.message).toContain("950");
    expect(done.settledOrders).toEqual([{ orderId: A3.orderId, amount: 950 }]);
    expect((await Order.findById(A3._id).lean()).paymentBreakdown.codPendingAmount).toBe(0);
    for (const b of [B2, B3]) {
      expect((await Order.findById(b._id).lean()).codSellerSettlement.status).toBe("PENDING_SELLER");
    }
    const res = await svc.getRiderCodByOutlet(rider._id);
    expect(outletOf(res, sellerA).dueAmount).toBe(0);
    expect(outletOf(res, sellerB).waitingAmount).toBe(1900);

    // The outlet is told, and sees the order with its share still to come.
    const Notification = (await import("../app/models/notification.js")).default;
    const note = await Notification.findOne({ recipient: sellerA._id, title: "COD cash paid to admin" }).lean();
    expect(note.message).toContain(A3.orderId);
    const row = (await svc.getSellerCodSummary(sellerA._id)).paidToAdmin.find((o) => o.orderId === A3.orderId);
    expect(row).toMatchObject({ paidToAdmin: 950, yourShare: 800, payoutStatus: "PENDING" });
  });

  test("seller pays again after a lost verify: the earlier captured payment is applied, no second checkout", async () => {
    const { RazorpayAdapter } = await import("../app/services/payment/providers/razorpay.adapter.js");
    const pending = await CodHandover.findOne({ seller: sellerB._id, status: "PENDING_SELLER" }).lean();
    await svc.confirmHandover({ sellerId: sellerB._id, handoverId: pending._id });
    const r = await svc.createSellerCodRequest({ sellerId: sellerB._id, amount: 100 });
    await SellerCodRequest.updateOne({ _id: r.requestId }, { $push: { gatewayOrderIds: "order_LOST_VERIFY" } });

    const initiate = jest.spyOn(RazorpayAdapter.prototype, "initiatePayment").mockRejectedValue(new Error("must not open a new checkout"));
    const status = jest.spyOn(RazorpayAdapter.prototype, "getPaymentStatus");
    try {
      // Razorpay busy (its 429): a plain 502, and still no new checkout.
      status.mockRejectedValueOnce({ statusCode: 429, error: { description: "Too many requests" } });
      await expect(svc.createSellerCodPaymentOrder({ sellerId: sellerB._id, requestId: r.requestId })).rejects.toMatchObject({ statusCode: 502 });

      status.mockResolvedValueOnce({ state: "captured", transactionId: "pay_lost", gatewayResponse: { amount_paid: 10000 } });
      const before = await adminAvailable();
      const res = await svc.createSellerCodPaymentOrder({ sellerId: sellerB._id, requestId: r.requestId });
      expect(res.alreadyPaid).toBe(true);
      expect(initiate).not.toHaveBeenCalled();
      const saved = await SellerCodRequest.findById(r.requestId).lean();
      expect(saved.status).toBe("PAID");
      expect(saved.gatewayPaymentId).toBe("pay_lost");
      expect(await adminAvailable()).toBe(before + 100);
    } finally {
      initiate.mockRestore();
      status.mockRestore();
    }
  });

  test("rider pays again after a lost verify: the earlier captured payment settles the cash first", async () => {
    const { RazorpayAdapter } = await import("../app/services/payment/providers/razorpay.adapter.js");
    const remit = await import("../app/services/finance/codRemittanceService.js");
    const CodRemittance = (await import("../app/models/codRemittance.js")).default;
    const A4 = await deliveredCodOrder(sellerA);
    await CodRemittance.create({ deliveryBoy: rider._id, amount: 950, gatewayOrderId: "order_RIDER_LOST" });

    const initiate = jest.spyOn(RazorpayAdapter.prototype, "initiatePayment").mockRejectedValue(new Error("must not open a new checkout"));
    const status = jest
      .spyOn(RazorpayAdapter.prototype, "getPaymentStatus")
      .mockResolvedValue({ state: "captured", transactionId: "pay_rider_lost", gatewayResponse: { amount_paid: 95000 } });
    try {
      const res = await remit.createCodRemittanceOrder({ deliveryBoyId: rider._id, amount: 950 });
      expect(res).toEqual({ alreadyPaid: true, totalSubmitted: 950 });
      expect(initiate).not.toHaveBeenCalled();
      expect((await Order.findById(A4._id).lean()).paymentBreakdown.codPendingAmount).toBe(0);
      const saved = await CodRemittance.findOne({ gatewayOrderId: "order_RIDER_LOST" }).lean();
      expect(saved.status).toBe("SETTLED");
      expect(saved.confirmedBy).toBe("recheck");
    } finally {
      initiate.mockRestore();
      status.mockRestore();
    }
  });
});
