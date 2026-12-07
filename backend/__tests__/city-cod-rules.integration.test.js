/**
 * City COD rules (COD on/off + max kg per COD order) against a REAL local
 * MongoDB. Skipped unless COD_IT_MONGO_URI is set; refuses anything but
 * localhost so it can never touch the live database:
 *
 *   COD_IT_MONGO_URI="mongodb://127.0.0.1:27999/cod_it?replicaSet=rs0" \
 *   FIREBASE_SERVICE_ACCOUNT= FIREBASE_DATABASE_URL= \
 *   npm test -- city-cod-rules.integration
 */
import { jest } from "@jest/globals";
import mongoose from "mongoose";

const URI = process.env.COD_IT_MONGO_URI || "";
const run = URI ? describe : describe.skip;

jest.setTimeout(60000);

let Seller, CityPaymentConfig, svc;
let puneSeller, nagpurSeller;

const admin = { role: "admin", id: new mongoose.Types.ObjectId(), name: "Admin" };
const sellerActor = (s) => ({ role: "seller", id: s._id, name: s.shopName, sellerCity: s.city });

// Hydrated cart lines as buildCheckoutPricingSnapshot produces them.
const line = (variantName, quantity, extra = {}) => ({ variantName, quantity, unit: "pack", unitValue: 1, ...extra });
const entry = (seller, items) => ({ sellerId: String(seller._id), items });

run("city COD rules — integration", () => {
  beforeAll(async () => {
    if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(URI)) {
      throw new Error("Refusing to run: COD_IT_MONGO_URI must be a localhost MongoDB");
    }
    if (process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_DATABASE_URL) {
      throw new Error("Refusing to run: blank FIREBASE_SERVICE_ACCOUNT and FIREBASE_DATABASE_URL for this test");
    }
    await mongoose.connect(URI);
    await mongoose.connection.db.dropDatabase();

    Seller = (await import("../app/models/seller.js")).default;
    CityPaymentConfig = (await import("../app/models/cityPaymentConfig.js")).default;
    svc = await import("../app/services/cityPaymentConfigService.js");
    await Promise.all([Seller.init(), CityPaymentConfig.init()]);

    const loc = { type: "Point", coordinates: [73.85, 18.52] };
    const base = { password: "x", isVerified: true, isActive: true, applicationStatus: "approved", location: loc, address: "Shop 1", state: "Maharashtra", pincode: "411001" };
    puneSeller = await Seller.create({ ...base, name: "P", email: "p@t.test", phone: "9100000002", shopName: "Pune Store", city: " Pune " });
    nagpurSeller = await Seller.create({ ...base, name: "N", email: "n@t.test", phone: "9100000003", shopName: "Nagpur Store", city: "Nagpur" });
  });

  afterAll(async () => {
    await mongoose.disconnect();
  });

  test("unconfigured cities allow COD with no limit", async () => {
    const { cities } = await svc.listCityPaymentConfigs();
    expect(cities.map((c) => c.city).sort()).toEqual(["nagpur", "pune"]);
    expect(cities.every((c) => c.codEnabled && c.codMaxKg === null)).toBe(true);
    const p = await svc.evaluateCodPolicy([entry(puneSeller, [line("1kg", 20)])]);
    expect(p).toMatchObject({ available: true, cartKg: 20, maxKg: null });
  });

  test("seller may change only their own city; admin any city", async () => {
    await expect(svc.setCityPaymentConfig("Nagpur", { codEnabled: false }, sellerActor(puneSeller))).rejects.toMatchObject({ statusCode: 403 });
    const own = await svc.setCityPaymentConfig("pune", { codEnabled: true, codMaxKg: 1 }, sellerActor(puneSeller));
    expect(own).toMatchObject({ city: "pune", codEnabled: true, codMaxKg: 1, updatedBy: { role: "seller" } });
    const byAdmin = await svc.setCityPaymentConfig("Nagpur", { codEnabled: false, codMaxKg: null }, admin);
    expect(byAdmin).toMatchObject({ city: "nagpur", codEnabled: false, updatedBy: { role: "admin" } });
  });

  test("bad input is rejected", async () => {
    await expect(svc.setCityPaymentConfig("pune", { codEnabled: "yes" }, admin)).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.setCityPaymentConfig("pune", { codEnabled: true, codMaxKg: -2 }, admin)).rejects.toMatchObject({ statusCode: 400 });
    await expect(svc.setCityPaymentConfig("pune", { codEnabled: true, codMaxKg: "abc" }, admin)).rejects.toMatchObject({ statusCode: 400 });
    // still the last good value
    expect((await svc.getCityPaymentConfig("Pune")).codMaxKg).toBe(1);
  });

  test("online-only city blocks COD", async () => {
    const p = await svc.evaluateCodPolicy([entry(nagpurSeller, [line("500g", 1)])]);
    expect(p).toMatchObject({ available: false, code: svc.COD_BLOCK_CODES.DISABLED });
    await expect(svc.assertCodAllowed([entry(nagpurSeller, [line("500g", 1)])])).rejects.toMatchObject({
      statusCode: 400,
      code: "COD_DISABLED_FOR_CITY",
    });
  });

  test("weight limit: up to the limit is allowed, above it is blocked", async () => {
    // Pune: max 1 kg
    const exactly = await svc.evaluateCodPolicy([entry(puneSeller, [line("500g", 2)])]);
    expect(exactly).toMatchObject({ available: true, cartKg: 1, maxKg: 1 });

    const over = await svc.evaluateCodPolicy([entry(puneSeller, [line("500g", 2), line("250 gm", 1)])]);
    expect(over).toMatchObject({ available: false, code: "COD_WEIGHT_LIMIT", cartKg: 1.25, maxKg: 1 });
    expect(over.message).toMatch(/1 kg/);

    // product sold by kg (no weight in the variant name)
    const byKg = await svc.evaluateCodPolicy([entry(puneSeller, [line("", 1.5, { unit: "kg", unitValue: 1 })])]);
    expect(byKg).toMatchObject({ available: false, cartKg: 1.5 });
  });

  test("turning COD back on with no limit shows COD again", async () => {
    await svc.setCityPaymentConfig("Nagpur", { codEnabled: true, codMaxKg: 0 }, sellerActor(nagpurSeller));
    const p = await svc.evaluateCodPolicy([entry(nagpurSeller, [line("1 kg", 10)])]);
    expect(p).toMatchObject({ available: true, cartKg: 10, maxKg: null });
    const row = await CityPaymentConfig.findOne({ city: "nagpur" }).lean();
    expect(row.history.map((h) => h.codEnabled)).toEqual([false, true]);
  });

  test("global COD switch off blocks COD in every city, on restores city rules", async () => {
    const Setting = (await import("../app/models/setting.js")).default;
    await Setting.create({ codEnabled: false });
    const off = await svc.evaluateCodPolicy([entry(nagpurSeller, [line("500g", 1)])]);
    expect(off).toMatchObject({ available: false, code: "COD_DISABLED" });
    await Setting.updateOne({}, { $set: { codEnabled: true } });
    const on = await svc.evaluateCodPolicy([entry(nagpurSeller, [line("500g", 1)])]);
    expect(on.available).toBe(true);
  });
});
