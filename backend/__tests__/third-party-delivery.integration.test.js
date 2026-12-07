/**
 * Third-party (Delhivery) delivery — end-to-end against a REAL local MongoDB
 * and a fake Delhivery server that implements the V6 contract endpoints.
 *
 * Skipped unless TP_IT_MONGO_URI is set. It refuses to run against anything
 * but localhost, and requires Firebase env to be blank, so it can never touch
 * the live database / services. Run it with (replica set needed for
 * transactions):
 *
 *   TP_IT_MONGO_URI="mongodb://127.0.0.1:27999/tp_it?replicaSet=rs0" \
 *   FIREBASE_SERVICE_ACCOUNT= FIREBASE_DATABASE_URL= \
 *   npm test -- third-party-delivery.integration
 */
import { jest } from "@jest/globals";
import http from "http";
import express from "express";
import request from "supertest";
import mongoose from "mongoose";

const URI = process.env.TP_IT_MONGO_URI || "";
const run = URI ? describe : describe.skip;

jest.setTimeout(60000);

/* ---------------- fake Delhivery ---------------- */
const fake = {
  calls: [],
  createMode: "ok", // ok | fail422 | fail500 | hang
  quoteMode: "ok", // ok | unserviceable | down
  fare: 61.4,
  nextId: 1000,
  track: new Map(), // providerOrderId -> data
};
let fakeServer;

function startFake() {
  return new Promise((resolve) => {
    fakeServer = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const json = body ? JSON.parse(body) : null;
        const send = (status, obj) => {
          res.writeHead(status, { "Content-Type": "application/json" });
          res.end(JSON.stringify(obj));
        };
        fake.calls.push({ method: req.method, url: req.url, headers: req.headers, body: json });
        if (req.url === "/core/api/v1/aaa/auth/client-credentials") {
          if (!req.headers["x-coreos-request-id"]) return send(400, { success: false });
          if (json?.clientId !== "test-client" || json?.audience !== "platform:app:coreos") return send(401, { success: false });
          return send(200, { data: { accessToken: `tok-${fake.calls.length}`, expiresIn: 86400, tokenType: "Bearer" } });
        }
        if (!req.headers["x-coreos-access"] || req.headers["x-client-code"] !== "TESTCODE" || !req.headers["x-coreos-request-id"]) {
          return send(403, { success: false, error: { code: 403, message: "Client validation failed" } });
        }
        if (req.url === "/local/api/proxy/v1/shipper/orders/create") {
          if (fake.createMode === "hang") return; // never answer -> client timeout
          if (fake.createMode === "fail422") return send(422, { success: false, error: { code: 400, message: "vehicleMode is required" } });
          if (fake.createMode === "fail500") return send(500, { success: false, error: { code: 500, message: "boom" } });
          const id = `CRN${fake.nextId++}`;
          fake.track.set(id, { orderId: id, status: "created", fulfilmentStatus: "searching_for_agent", clientReferenceOrderId: json.clientReferenceOrderId, trackingUrl: `https://v3.delhivery.com/local?order_id=${id}`, fareDetails: { estimatedFareDetails: { currency: "INR", amount: 59 } } });
          return send(202, { data: { success: true, order_id: id, message: "Order created successfully" }, success: true });
        }
        if (req.url === "/local/api/proxy/v1/shipper/pricing/quote") {
          if (fake.quoteMode === "unserviceable") return send(424, { success: false, error: { code: 424, message: "Serviceability Error: Origin is not serviceable" } });
          if (fake.quoteMode === "down") return send(500, { success: false, error: { code: 500, message: "boom" } });
          return send(200, { success: true, data: { service_type: "local", vehicles: [{ type: "3-wheeler", fare: { currency: "INR", amount: 200 } }, { type: "2-wheeler", fare: { currency: "INR", amount: fake.fare } }] } });
        }
        if (req.url === "/local/api/proxy/v1/shipper/orders/cancel") {
          return send(202, { data: { orderId: json.orderId, cancellationReason: json.cancellationReason }, success: true });
        }
        const m = req.url.match(/^\/local\/api\/proxy\/v1\/shipper\/orders\/([^/]+)$/);
        if (req.method === "GET" && m) {
          const d = fake.track.get(decodeURIComponent(m[1]));
          return d ? send(200, { data: d, success: true }) : send(404, { success: false, error: { code: 404, message: "Order not found" } });
        }
        return send(404, { success: false });
      });
    });
    fakeServer.listen(0, "127.0.0.1", () => resolve(fakeServer.address().port));
  });
}

const creates = () => fake.calls.filter((c) => c.url.endsWith("/orders/create"));
const cancels = () => fake.calls.filter((c) => c.url.endsWith("/orders/cancel"));
const waitFor = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("waitFor timed out");
};

/* ---------------- app modules (imported after env is set) ---------------- */
let Order, Seller, User, Delivery, DeliveryAssignment, CityDeliveryConfig;
let wf, tp, cfg, query;
let webhookApp;

let kolhapurSeller, puneSeller, customer, rider;
let seq = 0;

async function placeOrder(seller, extra = {}) {
  seq += 1;
  const o = new Order({
    orderId: `ORD-TPIT-${Date.now()}-${seq}`,
    customer: customer._id,
    seller: seller._id,
    items: [{ product: new mongoose.Types.ObjectId(), name: "Chicken Curry Cut", quantity: 1, price: 250 }],
    address: { name: "Test Customer", phone: "9000000001", address: "Flat 1, Test Road", city: seller.city, location: { lat: 18.52, lng: 73.85 } },
    paymentMode: "COD",
    paymentStatus: "PENDING_CASH_COLLECTION",
    payment: { method: "cash", status: "pending" },
    pricing: { subtotal: 250, deliveryFee: 30, total: 280 },
    status: "pending",
    workflowVersion: 2,
    workflowStatus: "SELLER_PENDING",
    sellerPendingExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
    ...extra,
  });
  await o.save();
  return o;
}

async function callUpdateStatus(orderId, body, user) {
  const { updateOrderStatus } = await import("../app/controller/orderController.js");
  let out;
  const res = { status(c) { this.code = c; return this; }, json(b) { out = { code: this.code, body: b }; return this; } };
  await updateOrderStatus({ params: { orderId }, body, user, headers: {} }, res);
  return out;
}

const markPacked = (seller, orderId) =>
  callUpdateStatus(orderId, { status: "packed" }, { id: String(seller._id), role: "seller" });

async function acceptedThirdPartyOrder() {
  const o = await placeOrder(puneSeller);
  await wf.sellerAcceptAtomic(puneSeller._id, o.orderId);
  await markPacked(puneSeller, o.orderId);
  return waitFor(async () => {
    const d = await Order.findById(o._id).lean();
    return d.deliveryFulfillment?.providerOrderId ? d : null;
  });
}

const hook = (data, key = "whk-test-key") =>
  request(webhookApp).post("/api/webhooks/delhivery").set("X-Api-Key", key).send(data);

run("third-party delivery (Delhivery) — integration", () => {
  beforeAll(async () => {
    if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URI)) {
      throw new Error(`Refusing to run: TP_IT_MONGO_URI must be a localhost MongoDB (got ${URI.replace(/\/\/.*@/, "//***@")})`);
    }
    if (process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_DATABASE_URL) {
      throw new Error("Refusing to run: blank FIREBASE_SERVICE_ACCOUNT and FIREBASE_DATABASE_URL for this test");
    }
    const port = await startFake();
    Object.assign(process.env, {
      DELHIVERY_ENV: "sandbox",
      DELHIVERY_BASE_URL: `http://127.0.0.1:${port}`,
      DELHIVERY_CLIENT_ID: "test-client",
      DELHIVERY_CLIENT_SECRET: "test-secret",
      DELHIVERY_CLIENT_CODE: "TESTCODE",
      DELHIVERY_WEBHOOK_URL: "https://example.test/api/webhooks/delhivery",
      DELHIVERY_WEBHOOK_API_KEY: "whk-test-key",
      DELHIVERY_TIMEOUT_MS: "800",
      DELHIVERY_POLL_INTERVAL_MS: "0",
    });

    await mongoose.connect(URI);
    await mongoose.connection.db.dropDatabase();

    Order = (await import("../app/models/order.js")).default;
    Seller = (await import("../app/models/seller.js")).default;
    User = (await import("../app/models/customer.js")).default;
    Delivery = (await import("../app/models/delivery.js")).default;
    DeliveryAssignment = (await import("../app/models/deliveryAssignment.js")).default;
    CityDeliveryConfig = (await import("../app/models/cityDeliveryConfig.js")).default;
    wf = await import("../app/services/orderWorkflowService.js");
    tp = await import("../app/services/thirdPartyDelivery/thirdPartyDispatchService.js");
    cfg = await import("../app/services/thirdPartyDelivery/cityDeliveryConfigService.js");
    query = await import("../app/services/orderQueryService.js");
    const { delhiveryWebhookRouter } = await import("../app/routes/deliveryConfigRoutes.js");
    webhookApp = express();
    webhookApp.use(express.json());
    webhookApp.use("/api/webhooks/delhivery", delhiveryWebhookRouter);

    await Promise.all([Order.init(), Seller.init(), Delivery.init(), CityDeliveryConfig.init()]);

    // Both stores at the same spot, so rider radius never hides an order —
    // only the delivery-method filter can.
    const loc = { type: "Point", coordinates: [73.85, 18.52] };
    const base = { password: "x", isVerified: true, isActive: true, applicationStatus: "approved", location: loc, address: "Shop 1, Market Road", state: "Maharashtra", pincode: "411001" };
    kolhapurSeller = await Seller.create({ ...base, name: "K", email: "k@t.test", phone: "9100000001", shopName: "Kolhapur Store", city: "Kolhapur" });
    puneSeller = await Seller.create({ ...base, name: "P", email: "p@t.test", phone: "9100000002", shopName: "Pune Store", city: " Pune " });
    customer = await User.create({ name: "Test Customer", phone: "9000000001" });
    rider = await Delivery.create({ name: "Rider", phone: "9200000001", isVerified: true, isOnline: true, location: loc, lastLocationAt: new Date() });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await new Promise((r) => fakeServer.close(r));
  });

  beforeEach(() => {
    fake.createMode = "ok";
  });

  /* ---- city configuration ---- */

  test("cities come from approved stores and default to OWN", async () => {
    const { cities, providers } = await cfg.listCityDeliveryConfigs();
    expect(cities.map((c) => c.city).sort()).toEqual(["kolhapur", "pune"]);
    expect(cities.every((c) => c.mode === "OWN")).toBe(true);
    expect(providers[0]).toMatchObject({ key: "delhivery", configured: true, environment: "sandbox" });
  });

  test("seller can change only their own city; admin any city", async () => {
    const asPuneSeller = { role: "seller", id: puneSeller._id, name: "Pune Store", sellerCity: puneSeller.city };
    await expect(cfg.setCityDeliveryConfig("Kolhapur", { mode: "THIRD_PARTY" }, asPuneSeller)).rejects.toMatchObject({ statusCode: 403 });
    const r = await cfg.setCityDeliveryConfig("Pune", { mode: "THIRD_PARTY", vehicleMode: "2-wheeler" }, asPuneSeller);
    expect(r).toMatchObject({ city: "pune", mode: "THIRD_PARTY", provider: "delhivery", vehicleMode: "2-wheeler" });
    await expect(cfg.setCityDeliveryConfig("Pune", { mode: "SOMETHING" }, { role: "admin" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(cfg.setCityDeliveryConfig("Pune", { mode: "THIRD_PARTY", vehicleMode: "rocket" }, { role: "admin" })).rejects.toMatchObject({ statusCode: 400 });
    await expect(cfg.setCityDeliveryConfig("Pune", { mode: "OWN" }, { role: "customer" })).rejects.toMatchObject({ statusCode: 403 });
    const row = await CityDeliveryConfig.findOne({ city: "pune" }).lean();
    expect(row.history.at(-1)).toMatchObject({ mode: "THIRD_PARTY", byRole: "seller" });
  });

  test("THIRD_PARTY cannot be enabled while provider keys are missing (OWN still can)", async () => {
    const saved = process.env.DELHIVERY_CLIENT_ID;
    delete process.env.DELHIVERY_CLIENT_ID;
    try {
      await expect(cfg.setCityDeliveryConfig("Kolhapur", { mode: "THIRD_PARTY" }, { role: "admin" })).rejects.toMatchObject({ statusCode: 400 });
      await expect(cfg.setCityDeliveryConfig("Kolhapur", { mode: "OWN" }, { role: "admin" })).resolves.toMatchObject({ mode: "OWN" });
    } finally {
      process.env.DELHIVERY_CLIENT_ID = saved;
    }
  });

  test("production keys are locked unless explicitly allowed", async () => {
    process.env.DELHIVERY_ENV = "production";
    try {
      await expect(cfg.setCityDeliveryConfig("Pune", { mode: "THIRD_PARTY" }, { role: "admin" })).rejects.toMatchObject({ statusCode: 400 });
      const p = (await import("../app/services/thirdPartyDelivery/providers.js")).listProviders()[0];
      expect(p.productionLocked).toBe(true);
    } finally {
      process.env.DELHIVERY_ENV = "sandbox";
    }
  });

  /* ---- routing ---- */

  test("new orders copy their city's method at placement", async () => {
    const pune = await placeOrder(puneSeller);
    const kol = await placeOrder(kolhapurSeller);
    expect(pune.deliveryFulfillment).toMatchObject({ mode: "THIRD_PARTY", provider: "delhivery", city: "pune", status: "NOT_SENT" });
    expect(kol.deliveryFulfillment.mode).toBe("OWN");
  });

  test("Pune (THIRD_PARTY) accept + packed -> sent to Delhivery once, never broadcast to riders", async () => {
    const before = creates().length;
    const o = await placeOrder(puneSeller);
    const accepted = await wf.sellerAcceptAtomic(puneSeller._id, o.orderId);
    expect(accepted.workflowStatus).toBe("DELIVERY_SEARCH");
    expect(accepted.deliverySearchExpiresAt).toBeFalsy();

    // accepting alone calls nobody; neither does the sweep
    await Order.updateOne({ _id: o._id }, { $set: { sellerAcceptedAt: new Date(Date.now() - 60000) } });
    await tp.runThirdPartyDeliverySweep();
    expect(creates().length).toBe(before);

    expect((await markPacked(puneSeller, o.orderId)).code).toBe(200);
    const done = await waitFor(async () => {
      const d = await Order.findById(o._id).lean();
      return d.deliveryFulfillment.providerOrderId ? d : null;
    });
    expect(done.deliveryFulfillment.status).toBe("CREATED");
    expect(creates().length).toBe(before + 1);
    expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId })).toBe(0);

    const call = creates().at(-1);
    expect(call.headers["x-client-code"]).toBe("TESTCODE");
    expect(call.headers["x-coreos-access"]).toMatch(/^tok-/);
    expect(call.body).toMatchObject({
      clientReferenceOrderId: o.orderId,
      serviceType: "local",
      vehicleMode: "2-wheeler",
      paymentType: "COD",
      pickupDetails: { contactDetails: { shipperName: "Pune Store", countryCode: "+91", phoneNumber: "9100000002" }, city: "Pune", pinCode: "411001", geoLocation: { latitude: "18.52", longitude: "73.85" } },
      dropDetails: { contactDetails: { consigneeName: "Test Customer", phoneNumber: "9000000001" }, address1: "Flat 1, Test Road" },
      webhook: { url: "https://example.test/api/webhooks/delhivery", xApiKey: "whk-test-key" },
      itemDetails: { value: 280 },
    });
    expect(call.body.dropOtpConfig).toMatchObject({ otpEnable: true, otpType: "CLIENT_GENERATED" });
    expect(call.body.dropDetails.otpValue).toMatch(/^\d{4}$/);
    // drop OTP is hidden from normal reads
    const plain = await Order.findById(o._id).lean();
    expect(plain.deliveryFulfillment.dropOtp).toBeUndefined();
  });

  test("Kolhapur (OWN) accept -> rider broadcast as before, no Delhivery call", async () => {
    const before = creates().length;
    const o = await placeOrder(kolhapurSeller);
    const accepted = await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId);
    expect(accepted.deliverySearchExpiresAt).toBeTruthy();
    expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId, status: "broadcasting" })).toBe(1);
    await new Promise((r) => setTimeout(r, 200));
    expect(creates().length).toBe(before);

    const { order } = await wf.deliveryAcceptAtomic(rider._id, o.orderId);
    expect(order.workflowStatus).toBe("DELIVERY_ASSIGNED");
    expect(String(order.deliveryBoy)).toBe(String(rider._id));
  });

  test("riders don't see or accept third-party orders", async () => {
    const tpOrder = await acceptedThirdPartyOrder();
    const own = await placeOrder(kolhapurSeller);
    await wf.sellerAcceptAtomic(kolhapurSeller._id, own.orderId);

    const list = await query.fetchAvailableOrdersForDelivery({ userId: rider._id, requestedLimit: 50 });
    const ids = list.orders.map((x) => x.orderId);
    expect(ids).toContain(own.orderId);
    expect(ids).not.toContain(tpOrder.orderId);

    await expect(wf.deliveryAcceptAtomic(rider._id, tpOrder.orderId)).rejects.toMatchObject({ statusCode: 409 });
    await expect(query.getOrderWithAccess(tpOrder.orderId, String(rider._id), "delivery")).rejects.toMatchObject({ statusCode: 403 });
  });

  test("rider-search timeout never cancels a third-party order", async () => {
    const o = await acceptedThirdPartyOrder();
    await wf.processDeliveryTimeoutJob({ orderId: o.orderId, attempt: 99 });
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("DELIVERY_SEARCH");
  });

  test("concurrent dispatch calls create only one Delhivery order", async () => {
    const o = await placeOrder(puneSeller);
    // accept without the background dispatch winning first: move state directly
    await Order.updateOne({ _id: o._id }, { $set: { workflowStatus: "DELIVERY_SEARCH", status: "packed", sellerAcceptedAt: new Date() } });
    const before = creates().length;
    const results = await Promise.all(Array.from({ length: 6 }, () => tp.dispatchThirdPartyOrder(o.orderId)));
    expect(results.filter((r) => r.dispatched).length).toBe(1);
    expect(creates().length).toBe(before + 1);
    // and again later: already has a provider order
    expect((await tp.dispatchThirdPartyOrder(o.orderId)).dispatched).toBe(false);
  });

  test("switching Pune back to OWN affects only new orders", async () => {
    const earlier = await placeOrder(puneSeller);
    await cfg.setCityDeliveryConfig("Pune", { mode: "OWN" }, { role: "admin", name: "Admin" });
    const later = await placeOrder(puneSeller);
    expect(later.deliveryFulfillment.mode).toBe("OWN");

    const before = creates().length;
    await wf.sellerAcceptAtomic(puneSeller._id, later.orderId);
    expect(await DeliveryAssignment.countDocuments({ orderId: later.orderId })).toBe(1);

    await wf.sellerAcceptAtomic(puneSeller._id, earlier.orderId); // placed while THIRD_PARTY
    await markPacked(puneSeller, earlier.orderId);
    await waitFor(async () => (await Order.findById(earlier._id).lean()).deliveryFulfillment.providerOrderId);
    expect(creates().length).toBe(before + 1);

    await cfg.setCityDeliveryConfig("Pune", { mode: "THIRD_PARTY" }, { role: "admin", name: "Admin" });
  });

  test("order without a snapshot (pre-feature) gets the city's current method at accept", async () => {
    const o = await placeOrder(puneSeller);
    await Order.collection.updateOne({ _id: o._id }, { $unset: { deliveryFulfillment: "" } });
    await wf.sellerAcceptAtomic(puneSeller._id, o.orderId);
    await markPacked(puneSeller, o.orderId);
    const d = await waitFor(async () => {
      const x = await Order.findById(o._id).lean();
      return x.deliveryFulfillment?.providerOrderId ? x : null;
    });
    expect(d.deliveryFulfillment.mode).toBe("THIRD_PARTY");
  });

  /* ---- status sync ---- */

  test("webhook rejects a wrong X-Api-Key", async () => {
    const o = await acceptedThirdPartyOrder();
    const res = await hook({ orderId: o.deliveryFulfillment.providerOrderId, fulfilmentStatus: "agent_assigned" }, "nope");
    expect(res.status).toBe(401);
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("DELIVERY_SEARCH");
  });

  test("webhooks drive the workflow forward to delivered; late/out-of-order ones are ignored", async () => {
    const o = await acceptedThirdPartyOrder();
    const id = o.deliveryFulfillment.providerOrderId;
    const partnerInfo = { name: "Utkarsh Rider", vehicleNumber: "MH12AB1234", vehicleType: "2-wheeler", mobile: { countryCode: "91", mobileNumber: "9718205080" }, location: { lat: 18.5, long: 73.8 } };

    let r = await hook({ data: { orderId: id, status: "assigned", fulfilmentStatus: "agent_assigned", partnerInfo, trackingUrl: "https://v3.delhivery.com/local?order_id=" + id } });
    expect(r.status).toBe(200);
    let d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("DELIVERY_ASSIGNED");
    expect(d.deliveryBoy).toBeFalsy();
    expect(d.deliveryFulfillment.partner).toMatchObject({ name: "Utkarsh Rider", phone: "9718205080", vehicleNumber: "MH12AB1234" });
    expect(d.deliveryFulfillment.trackingUrl).toContain(id);

    await hook({ orderId: id, status: "assigned", fulfilmentStatus: "at_pickup" });
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("PICKUP_READY");

    await hook({ orderId: id, status: "inProgress", fulfilmentStatus: "out_for_delivery" });
    d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("OUT_FOR_DELIVERY");
    expect(d.status).toBe("out_for_delivery");

    // duplicate + stale webhooks
    await hook({ orderId: id, status: "inProgress", fulfilmentStatus: "out_for_delivery" });
    await hook({ orderId: id, status: "assigned", fulfilmentStatus: "agent_assigned" });
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("OUT_FOR_DELIVERY");

    await hook({ orderId: id, status: "inProgress", fulfilmentStatus: "at_delivery" });
    expect((await Order.findById(o._id).lean()).deliveryRiderStep).toBe(4);

    await hook({ orderId: id, status: "delivered", fulfilmentStatus: "order_delivered" });
    d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("DELIVERED");
    expect(d.status).toBe("delivered");
    expect(d.deliveredAt).toBeTruthy();
    expect(d.deliveryFulfillment.status).toBe("DELIVERED");
    expect(d.financeFlags?.deliveredSettlementApplied).toBe(true);
    expect(d.settlementStatus?.riderPayout).toBe("NOT_APPLICABLE");

    // after delivery nothing moves it
    await hook({ orderId: id, status: "cancelled", fulfilmentStatus: "cancelled" });
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("DELIVERED");
  });

  test("polling (Track API) applies status when webhooks are missed", async () => {
    const o = await acceptedThirdPartyOrder();
    const id = o.deliveryFulfillment.providerOrderId;
    fake.track.set(id, { ...fake.track.get(id), status: "inProgress", fulfilmentStatus: "out_for_delivery" });
    await Order.updateOne({ _id: o._id }, { $set: { "deliveryFulfillment.lastSyncedAt": new Date(0) } });
    await tp.runThirdPartyDeliverySweep();
    const d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("OUT_FOR_DELIVERY");
    expect(d.deliveryFulfillment.estimatedFare).toBe(59);
  });

  /* ---- cancellation ---- */

  test("customer cancel also cancels at Delhivery", async () => {
    const o = await acceptedThirdPartyOrder();
    const before = cancels().length;
    await wf.customerCancelV2(customer._id, o.orderId, "changed mind");
    expect(cancels().length).toBe(before + 1);
    expect(cancels().at(-1).body).toEqual({ orderId: o.deliveryFulfillment.providerOrderId, cancellationReason: "service is no longer required" });
    const d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("CANCELLED");
    expect(d.deliveryFulfillment.status).toBe("CANCELLED");
    // a late webhook can't revive it
    await hook({ orderId: o.deliveryFulfillment.providerOrderId, status: "assigned", fulfilmentStatus: "agent_assigned" });
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("CANCELLED");
  });

  test("Delhivery cancelling on its own -> order waits again and can be re-sent; old id ignored", async () => {
    const o = await acceptedThirdPartyOrder();
    const oldId = o.deliveryFulfillment.providerOrderId;
    await hook({ orderId: oldId, status: "assigned", fulfilmentStatus: "agent_assigned" });
    await hook({ orderId: oldId, status: "cancelled", fulfilmentStatus: "cancelled", cancellationReason: "taking too long to assign a driver" });
    let d = await Order.findById(o._id).lean();
    expect(d.deliveryFulfillment.status).toBe("PROVIDER_CANCELLED");
    expect(d.workflowStatus).toBe("DELIVERY_SEARCH");
    expect(d.status).not.toBe("cancelled");

    const r = await tp.dispatchThirdPartyOrder(o.orderId, { source: "admin", manual: true });
    expect(r.dispatched).toBe(true);
    d = await Order.findById(o._id).lean();
    expect(d.deliveryFulfillment.providerOrderId).not.toBe(oldId);
    expect(d.deliveryFulfillment.previousProviderOrderIds).toContain(oldId);

    const late = await hook({ orderId: oldId, status: "inProgress", fulfilmentStatus: "out_for_delivery" });
    expect(late.status).toBe(200);
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("DELIVERY_SEARCH");
  });

  /* ---- failures & retries ---- */

  async function failedOrder(mode) {
    fake.createMode = mode;
    const o = await placeOrder(puneSeller);
    await Order.updateOne({ _id: o._id }, { $set: { workflowStatus: "DELIVERY_SEARCH", status: "packed", sellerAcceptedAt: new Date() } });
    const r = await tp.dispatchThirdPartyOrder(o.orderId);
    fake.createMode = "ok";
    return { o, r, d: await Order.findById(o._id).lean() };
  }

  test("422 (bad payload) -> FAILED, not auto-retried", async () => {
    const { d } = await failedOrder("fail422");
    expect(d.deliveryFulfillment).toMatchObject({ status: "FAILED", needsManualCheck: false, nextRetryAt: null });
    expect(d.deliveryFulfillment.lastError).toContain("vehicleMode is required");
  });

  test("500 -> FAILED with backoff, sweep retries when due", async () => {
    const { o, d } = await failedOrder("fail500");
    expect(d.deliveryFulfillment.status).toBe("FAILED");
    expect(d.deliveryFulfillment.nextRetryAt).toBeTruthy();
    await Order.updateOne({ _id: o._id }, { $set: { "deliveryFulfillment.nextRetryAt": new Date(Date.now() - 1000) } });
    await tp.runThirdPartyDeliverySweep();
    const after = await Order.findById(o._id).lean();
    expect(after.deliveryFulfillment.providerOrderId).toMatch(/^CRN/);
    expect(after.deliveryFulfillment.attempts).toBe(2);
  });

  test("timeout -> needs manual check; sweep never re-sends it; admin can", async () => {
    const { o, d } = await failedOrder("hang");
    expect(d.deliveryFulfillment).toMatchObject({ status: "FAILED", needsManualCheck: true });
    const before = creates().length;
    await Order.updateOne({ _id: o._id }, { $set: { "deliveryFulfillment.nextRetryAt": new Date(0) } });
    await tp.runThirdPartyDeliverySweep();
    expect(creates().length).toBe(before);
    expect((await tp.dispatchThirdPartyOrder(o.orderId)).dispatched).toBe(false);
    expect((await tp.dispatchThirdPartyOrder(o.orderId, { manual: true })).dispatched).toBe(true);
  });

  test("expired token (401) is refreshed once and the call succeeds", async () => {
    const o = await acceptedThirdPartyOrder();
    // make the fake reject the cached token once
    const origEmit = fakeServer.emit.bind(fakeServer);
    let rejected = false;
    fakeServer.emit = (ev, req, res, ...rest) => {
      if (ev === "request" && !rejected && req.method === "GET" && req.url.includes("/shipper/orders/CRN")) {
        rejected = true;
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ success: false, error: { code: 401, message: "Token has expired" } }));
        return true;
      }
      return origEmit(ev, req, res, ...rest);
    };
    try {
      const tokensBefore = fake.calls.filter((c) => c.url.includes("client-credentials")).length;
      const r = await tp.refreshThirdPartyOrder(o.orderId, { source: "admin" });
      expect(rejected).toBe(true);
      expect(r.reason).not.toBe("API_ERROR");
      expect(fake.calls.filter((c) => c.url.includes("client-credentials")).length).toBe(tokensBefore + 1);
    } finally {
      fakeServer.emit = origEmit;
    }
  });

  /* ---- admin cancel from the generic status screen ---- */

  test("admin cancel of an OWN order in rider search -> workflow CANCELLED, riders can't take it", async () => {
    const o = await placeOrder(kolhapurSeller);
    await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId);
    const r = await callUpdateStatus(o.orderId, { status: "cancelled" }, { id: String(new mongoose.Types.ObjectId()), role: "admin" });
    expect(r.code).toBe(200);
    const d = await Order.findById(o._id).lean();
    expect(d.status).toBe("cancelled");
    expect(d.workflowStatus).toBe("CANCELLED");
    expect(d.cancelledBy).toBe("admin");
    expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId, status: "broadcasting" })).toBe(0);
    const list = await query.fetchAvailableOrdersForDelivery({ userId: rider._id, requestedLimit: 50 });
    expect(list.orders.map((x) => x.orderId)).not.toContain(o.orderId);
    await expect(wf.deliveryAcceptAtomic(rider._id, o.orderId)).rejects.toMatchObject({ statusCode: 409 });
  });

  test("admin cancel of a THIRD_PARTY order -> workflow CANCELLED + Delhivery cancel", async () => {
    const o = await acceptedThirdPartyOrder();
    const before = cancels().length;
    const r = await callUpdateStatus(o.orderId, { status: "cancelled" }, { id: String(new mongoose.Types.ObjectId()), role: "admin" });
    expect(r.code).toBe(200);
    const d = await Order.findById(o._id).lean();
    expect(d.workflowStatus).toBe("CANCELLED");
    expect(d.deliveryFulfillment.status).toBe("CANCELLED");
    expect(cancels().length).toBe(before + 1);
  });

  test("admin marks delivered -> workflow DELIVERED", async () => {
    const o = await placeOrder(kolhapurSeller);
    await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId);
    await wf.deliveryAcceptAtomic(rider._id, o.orderId);
    const r = await callUpdateStatus(o.orderId, { status: "delivered" }, { id: String(new mongoose.Types.ObjectId()), role: "admin" });
    expect(r.code).toBe(200);
    expect((await Order.findById(o._id).lean()).workflowStatus).toBe("DELIVERED");
  });

  test("customer sees the drop OTP; seller does not", async () => {
    const o = await acceptedThirdPartyOrder();
    const asCustomer = await query.getOrderWithAccess(o.orderId, String(customer._id), "customer");
    expect(asCustomer.payload.deliveryFulfillment.dropOtp).toMatch(/^\d{4}$/);
    const asSeller = await query.getOrderWithAccess(o.orderId, String(puneSeller._id), "seller");
    expect(asSeller.payload.deliveryFulfillment.dropOtp).toBeUndefined();
  });
});

/* ---------------- delivery fee + advance orders ---------------- */
run("third-party fee and advance orders — integration", () => {
  const drop = { lat: 18.53, lng: 73.86 };
  let slots, quotes, scheduled;

  const inIst = (ms) => {
    const iso = new Date(Date.now() + ms + 5.5 * 3600 * 1000).toISOString();
    return { scheduledDate: iso.slice(0, 10), scheduledStartTime: iso.slice(11, 16) };
  };
  const advance = (seller, ms, extra = {}) =>
    placeOrder(seller, { deliveryMethod: "SCHEDULED", timeSlot: "slot", ...inIst(ms), ...extra });
  const quoteCalls = () => fake.calls.filter((c) => c.url.endsWith("/pricing/quote")).length;

  beforeAll(async () => {
    const port = await startFake();
    process.env.DELHIVERY_BASE_URL = `http://127.0.0.1:${port}`;
    await mongoose.connect(URI);
    slots = await import("../app/services/deliverySlotService.js");
    quotes = await import("../app/services/thirdPartyDelivery/thirdPartyQuoteService.js");
    scheduled = await import("../app/services/scheduledOrderService.js");
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await new Promise((r) => fakeServer.close(r));
  });

  beforeEach(() => {
    fake.quoteMode = "ok";
    quotes.resetThirdPartyQuoteCache();
  });

  test("third-party city: partner's quote is the fee, Express is hidden", async () => {
    const r = await slots.getDeliveryOptionsAndSlots({ sellerId: puneSeller._id, customerLocation: drop });
    expect(r.deliveryOptions.NORMAL.deliveryFee).toBe(62); // 61.4 rounded up
    expect(r.deliveryOptions.SCHEDULED.deliveryFee).toBe(62);
    expect(r.deliveryOptions.EXPRESS).toMatchObject({ hidden: true, available: false });
    expect(await slots.isExpressBlockedForSellers([puneSeller._id])).toBe(true);
  });

  test("checkout bill charges the quote, even with a free-delivery coupon", async () => {
    const Product = (await import("../app/models/product.js")).default;
    const Coupon = (await import("../app/models/coupon.js")).default;
    const { buildCheckoutPricingSnapshot } = await import("../app/services/checkoutPricingService.js");
    const id = () => new mongoose.Types.ObjectId();
    const product = await Product.create({ name: "Curry Cut", slug: "curry-cut-tp", price: 250, stock: 50, headerId: id(), categoryId: id(), subcategoryId: id(), sellerId: puneSeller._id, status: "active" });
    await Coupon.create({ code: "FREEDEL", title: "Free delivery", couponType: "free_delivery", discountType: "free_delivery", discountValue: 0, isActive: true, validFrom: new Date(Date.now() - 86400000), validTill: new Date(Date.now() + 86400000) });

    const snap = await buildCheckoutPricingSnapshot({
      orderItems: [{ product: product._id, quantity: 1 }],
      address: { location: drop },
      couponCode: "FREEDEL",
      tipAmount: 20,
    });
    const bill = snap.aggregateBreakdown;
    expect(bill.deliveryFeeCharged).toBe(62);
    expect(bill.isFreeDeliveryApplied).toBe(false);
    expect(bill.grandTotal).toBe(Number((250 + 62 + bill.handlingFeeCharged).toFixed(2)));
    expect(bill.riderPayoutTotal).toBe(0);
    expect(bill.tipTotal).toBe(0);
    expect(bill.thirdPartyDelivery).toBe(true);
  });

  test("own-delivery city: no quote call, fee and Express untouched", async () => {
    const before = quoteCalls();
    const r = await slots.getDeliveryOptionsAndSlots({ sellerId: kolhapurSeller._id, customerLocation: drop });
    expect(quoteCalls()).toBe(before);
    expect(r.deliveryOptions.EXPRESS.hidden).toBe(false);
    expect(await slots.isExpressBlockedForSellers([kolhapurSeller._id])).toBe(false);
  });

  test("quote is cached; unserviceable refuses; API down keeps own fee", async () => {
    const args = { sellerId: puneSeller._id, location: drop };
    const before = quoteCalls();
    await quotes.getThirdPartyDeliveryFee(args);
    await quotes.getThirdPartyDeliveryFee(args);
    expect(quoteCalls()).toBe(before + 1);

    quotes.resetThirdPartyQuoteCache();
    fake.quoteMode = "unserviceable";
    await expect(quotes.getThirdPartyDeliveryFee(args)).rejects.toMatchObject({ code: "LOCATION_NOT_SERVICEABLE" });
    const r = await slots.getDeliveryOptionsAndSlots({ sellerId: puneSeller._id, customerLocation: drop });
    expect(r.isServiceable).toBe(false);

    fake.quoteMode = "down";
    await expect(quotes.getThirdPartyDeliveryFee(args)).resolves.toEqual({ fee: null, providerFare: null });
  });

  test.each([
    ["own", () => kolhapurSeller],
    ["third-party", () => puneSeller],
  ])("advance order (%s): held after booking, released by the reminder accept", async (kind, pick) => {
    const seller = pick();
    const o = await advance(seller, 4 * 86400000);
    const sentBefore = creates().length;

    const held = await wf.sellerAcceptAtomic(seller._id, o.orderId);
    expect(held.workflowStatus).toBe("SELLER_ACCEPTED");
    expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId })).toBe(0);
    const list = await query.fetchAvailableOrdersForDelivery({ userId: rider._id, requestedLimit: 100 });
    expect(list.orders.map((x) => x.orderId)).not.toContain(o.orderId);
    await expect(wf.sellerAcceptAtomic(seller._id, o.orderId)).rejects.toMatchObject({ statusCode: 409 });
    expect((await markPacked(seller, o.orderId)).code).toBe(409);
    await scheduled.sendDueScheduledReminders();
    expect((await Order.findById(o._id).lean()).scheduledReminderSentAt).toBeFalsy();
    expect((await scheduled.listDueScheduledOrders(seller._id)).map((x) => x.orderId)).not.toContain(o.orderId);

    // the slot is now 50 minutes away
    await Order.updateOne({ _id: o._id }, { $set: inIst(50 * 60000) });
    expect(await scheduled.sendDueScheduledReminders()).toBe(1);
    expect(await scheduled.sendDueScheduledReminders()).toBe(0);
    expect((await scheduled.listDueScheduledOrders(seller._id)).map((x) => x.orderId)).toContain(o.orderId);

    // admin is told only inside the last 30 minutes, once
    expect(await scheduled.sendUnconfirmedAdminAlerts()).toBe(0);
    await Order.updateOne({ _id: o._id }, { $set: inIst(20 * 60000) });
    expect(await scheduled.sendUnconfirmedAdminAlerts()).toBe(1);
    expect(await scheduled.sendUnconfirmedAdminAlerts()).toBe(0);
    expect((await scheduled.listUnconfirmedScheduledOrders()).map((x) => x.orderId)).toContain(o.orderId);

    const released = await wf.sellerAcceptAtomic(seller._id, o.orderId);
    expect(released.workflowStatus).toBe("DELIVERY_SEARCH");
    expect(creates().length).toBe(sentBefore);
    expect((await scheduled.listUnconfirmedScheduledOrders()).map((x) => x.orderId)).not.toContain(o.orderId);
    if (kind === "own") {
      expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId, status: "broadcasting" })).toBe(1);
    } else {
      expect((await markPacked(seller, o.orderId)).code).toBe(200);
      await waitFor(async () => (await Order.findById(o._id).lean()).deliveryFulfillment.providerOrderId);
      expect(creates().length).toBe(sentBefore + 1);
    }
  });

  test("no rider: advance order keeps searching and alerts admin; normal order too, until 15 minutes", async () => {
    const exhaust = async (o) => {
      await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId);
      await Order.updateOne({ _id: o._id }, { $set: { deliverySearchExpiresAt: new Date(Date.now() - 1000), "deliverySearchMeta.attempt": 3 }, $addToSet: { skippedBy: rider._id } });
      await wf.processDeliveryTimeoutJob({ orderId: o.orderId, attempt: 3 });
      return Order.findById(o._id).lean();
    };
    const adv = await exhaust(await advance(kolhapurSeller, 40 * 60000));
    expect(adv.workflowStatus).toBe("DELIVERY_SEARCH");
    expect(adv.scheduledRiderAlertAt).toBeTruthy();
    // a rider who missed the first popup is offered the order again
    expect(adv.skippedBy).toHaveLength(0);
    expect(adv.deliverySearchExpiresAt.getTime()).toBeGreaterThan(Date.now() + 2 * 60000);
    const flagged = await scheduled.listUnconfirmedScheduledOrders();
    expect(flagged.find((x) => x.orderId === adv.orderId)?.problem).toBe("NO_RIDER");

    // a rider can still take it, which clears the admin list
    await wf.deliveryAcceptAtomic(rider._id, adv.orderId);
    expect((await scheduled.listUnconfirmedScheduledOrders()).map((x) => x.orderId)).not.toContain(adv.orderId);

    // normal order: stays open with an admin alert until 15 minutes are up
    const open = await exhaust(await placeOrder(kolhapurSeller));
    expect(open.workflowStatus).toBe("DELIVERY_SEARCH");
    expect(open.scheduledRiderAlertAt).toBeTruthy();
    expect(open.skippedBy).toHaveLength(0);
    expect((await scheduled.listUnconfirmedScheduledOrders()).find((x) => x.orderId === open.orderId)?.problem).toBe("NO_RIDER");

    const expireRound = (acceptedMinutesAgo) =>
      Order.updateOne({ _id: open._id }, { $set: { deliverySearchExpiresAt: new Date(Date.now() - 1000), sellerAcceptedAt: new Date(Date.now() - acceptedMinutesAgo * 60000) } });

    // the last round is cut short so it ends at the 15 minute mark
    await expireRound(14);
    await wf.processDeliveryTimeoutJob({ orderId: open.orderId });
    expect((await Order.findById(open._id).lean()).deliverySearchExpiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 61000);

    await expireRound(16);
    await wf.processDeliveryTimeoutJob({ orderId: open.orderId });
    expect((await Order.findById(open._id).lean()).workflowStatus).toBe("CANCELLED");
    await expect(wf.adminAssignRiderAtomic(open.orderId, rider._id)).rejects.toMatchObject({ statusCode: 409 });
  });

  test("admin assigns a waiting order, even after the rider skipped it", async () => {
    const o = await placeOrder(kolhapurSeller);
    await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId);
    await Order.updateOne({ _id: o._id }, { $addToSet: { skippedBy: rider._id }, $set: { deliverySearchExpiresAt: new Date(Date.now() - 1000) } });

    const { listAssignableRiders } = await import("../app/services/deliveryNearbyService.js");
    expect((await listAssignableRiders(kolhapurSeller._id))[0]).toMatchObject({ name: "Rider", isOnline: true, distanceKm: 0 });

    await expect(wf.adminAssignRiderAtomic(o.orderId, new mongoose.Types.ObjectId())).rejects.toMatchObject({ statusCode: 400 });
    await wf.adminAssignRiderAtomic(o.orderId, rider._id);
    const done = await Order.findById(o._id).lean();
    expect(done).toMatchObject({ workflowStatus: "DELIVERY_ASSIGNED", deliveryRiderStep: 1 });
    expect(String(done.deliveryBoy)).toBe(String(rider._id));
    expect(await DeliveryAssignment.countDocuments({ orderId: o.orderId, status: "assigned" })).toBe(1);
    await expect(wf.adminAssignRiderAtomic(o.orderId, rider._id)).rejects.toMatchObject({ statusCode: 409 });
  });

  test("advance order inside the last hour goes straight to the normal flow", async () => {
    const o = await advance(kolhapurSeller, 40 * 60000);
    expect((await wf.sellerAcceptAtomic(kolhapurSeller._id, o.orderId)).workflowStatus).toBe("DELIVERY_SEARCH");
  });
});

/* ---------------- pure unit tests (always run) ---------------- */
describe("Delhivery status mapping", () => {
  test("normalizes fulfilment states", async () => {
    const { normalizeFulfilmentStatus } = await import("../app/services/thirdPartyDelivery/thirdPartyDispatchService.js");
    expect(normalizeFulfilmentStatus({ fulfilmentStatus: "at_stop2" })).toBe("out_for_delivery");
    expect(normalizeFulfilmentStatus({ fulfilmentStatus: "AGENT_ASSIGNED" })).toBe("agent_assigned");
    expect(normalizeFulfilmentStatus({ status: "delivered" })).toBe("order_delivered");
    expect(normalizeFulfilmentStatus({ status: "inProgress" })).toBe("out_for_delivery");
    expect(normalizeFulfilmentStatus({ status: "cancelled", fulfilmentStatus: "" })).toBe("cancelled");
    expect(normalizeFulfilmentStatus({})).toBe(null);
  });
});
