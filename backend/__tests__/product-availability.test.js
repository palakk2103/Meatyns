import {
  checkPurchasable,
  syncProductSwitchWithVariants,
} from "../app/services/productAvailabilityService.js";
import { getSellerStoreStatus } from "../app/services/storeStatusService.js";
import { applyCityPriceToProduct } from "../app/services/cityPricingService.js";

describe("product availability (ON/OFF + stock mode)", () => {
  const base = { name: "Curry Cut", stock: 5, variants: [] };

  it("treats products saved before the switches existed as ON / counted", () => {
    expect(checkPurchasable(base).ok).toBe(true);
    expect(checkPurchasable({ ...base, stock: 0 }).ok).toBe(false);
  });

  it("blocks a product switched OFF, whatever the stock", () => {
    expect(checkPurchasable({ ...base, isAvailable: false }).ok).toBe(false);
    expect(checkPurchasable({ ...base, isAvailable: false, stockMode: "toggle" }).ok).toBe(false);
  });

  it("ignores stock in toggle mode", () => {
    expect(checkPurchasable({ ...base, stock: 0, stockMode: "toggle" }, "", 10).ok).toBe(true);
  });

  it("checks quantity against stock in quantity mode", () => {
    const r = checkPurchasable(base, "", 6);
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/Only 5 left/);
  });

  it("blocks a variant switched OFF but allows the others", () => {
    const p = {
      ...base,
      variants: [
        { name: "500g", sku: "A", stock: 3, isAvailable: false },
        { name: "1kg", sku: "B", stock: 3 },
      ],
    };
    expect(checkPurchasable(p, "A").ok).toBe(false);
    expect(checkPurchasable(p, "B").ok).toBe(true);
  });

  it("finds a variant without SKU by its name", () => {
    const p = { ...base, variants: [{ name: "500g", stock: 2 }] };
    expect(checkPurchasable(p, "500g").ok).toBe(true);
  });

  it("turns the product OFF when every variant is OFF, and ON again with one", () => {
    const p = { isAvailable: true, variants: [{ isAvailable: false }, { isAvailable: false }] };
    syncProductSwitchWithVariants(p);
    expect(p.isAvailable).toBe(false);
    p.variants[1].isAvailable = true;
    syncProductSwitchWithVariants(p, { variantTurnedOn: true });
    expect(p.isAvailable).toBe(true);
  });
});

describe("store status: holidays and India time", () => {
  const seller = {
    isActive: true,
    applicationStatus: "approved",
    isOnline: true,
    storeHours: {
      enabled: true,
      schedule: [
        { day: "Monday", openTime: "09:00", closeTime: "21:00", isOpen: true },
        { day: "Tuesday", openTime: "09:00", closeTime: "21:00", isOpen: true },
      ],
    },
  };

  it("is closed all day on a holiday, even with the manual toggle on", () => {
    // 2026-08-10 is a Monday; 06:00Z = 11:30 IST (inside hours)
    const at = new Date("2026-08-10T06:00:00Z");
    const s = getSellerStoreStatus(
      { ...seller, isManualOverride: true, holidays: [{ date: "2026-08-10", reason: "Festival" }] },
      at,
    );
    expect(s.isOpen).toBe(false);
    expect(s.reason).toBe("holiday");
    expect(s.holiday.reason).toBe("Festival");
    expect(s.nextOpen).toEqual({ date: "2026-08-11", day: "Tuesday", time: "09:00" });
  });

  it("uses India time, not the server's", () => {
    // 2026-08-10T16:00Z = 21:30 IST Monday -> after closing
    const s = getSellerStoreStatus(seller, new Date("2026-08-10T16:00:00Z"));
    expect(s.isOpen).toBe(false);
    expect(s.reason).toBe("outside_hours");
    expect(s.nextOpen.day).toBe("Tuesday");
    // 2026-08-10T03:00Z = 08:30 IST Monday -> opens today at 09:00
    const early = getSellerStoreStatus(seller, new Date("2026-08-10T03:00:00Z"));
    expect(early.nextOpen).toEqual({ date: "2026-08-10", day: "Monday", time: "09:00" });
  });
});

describe("city price", () => {
  it("sets product and matching variant prices, leaving others", () => {
    const p = {
      price: 100,
      salePrice: 90,
      variants: [
        { name: "500g", price: 100, salePrice: 90 },
        { name: "2kg", price: 380, salePrice: 0 },
      ],
    };
    applyCityPriceToProduct(p, {
      price: 120,
      salePrice: 110,
      variants: [{ name: "500G", price: 120, salePrice: 110 }],
    });
    expect([p.price, p.salePrice]).toEqual([120, 110]);
    expect(p.variants[0]).toMatchObject({ price: 120, salePrice: 110 });
    expect(p.variants[1]).toMatchObject({ price: 380, salePrice: 0 });
  });
});
