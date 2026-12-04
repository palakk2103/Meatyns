import { jest } from "@jest/globals";
import mongoose from "mongoose";
import Category from "../app/models/category.js";
import Seller from "../app/models/seller.js";
import {
  buildCityCategoryFilter,
  clearCategoryCityCache,
  filterCategoryTree,
  getHiddenCategoryIds,
  isProductHiddenInCity,
  parseCityList,
} from "../app/services/categoryCityService.js";

const id = () => new mongoose.Types.ObjectId();
const lean = (value) => ({ select: () => ({ lean: async () => value }) });

const grocery = id();
const atta = id(); // sub-category of Grocery
const chicken = id();
const kolhapurStore = id();
const puneStore = id();

beforeEach(() => {
  clearCategoryCityCache();
  jest.restoreAllMocks();
  jest.spyOn(Category, "find").mockReturnValue(
    lean([
      { _id: grocery, parentId: null, cities: ["kolhapur"] },
      { _id: atta, parentId: grocery, cities: [] },
      { _id: chicken, parentId: null, cities: [] },
    ]),
  );
  jest.spyOn(Seller, "find").mockReturnValue(
    lean([
      { _id: kolhapurStore, city: "Kolhapur" },
      { _id: puneStore, city: " Pune " },
    ]),
  );
});

describe("city-limited categories", () => {
  it("parses the city list sent by the admin form", () => {
    expect(parseCityList('["Kolhapur"," pune","kolhapur"]')).toEqual(["kolhapur", "pune"]);
    expect(parseCityList("Kolhapur, Pune")).toEqual(["kolhapur", "pune"]);
    expect(parseCityList("[]")).toEqual([]);
    expect(parseCityList(undefined)).toEqual([]);
  });

  it("hides Grocery and its sub-categories outside Kolhapur", async () => {
    const pune = await getHiddenCategoryIds("Pune");
    expect(pune.has(String(grocery))).toBe(true);
    expect(pune.has(String(atta))).toBe(true);
    expect(pune.has(String(chicken))).toBe(false);

    const kolhapur = await getHiddenCategoryIds(" KOLHAPUR ");
    expect(kolhapur.size).toBe(0);

    // Store without a city: a limited category is not shown.
    expect((await getHiddenCategoryIds("")).has(String(grocery))).toBe(true);
  });

  it("checks products by header, category or sub-category", async () => {
    expect(await isProductHiddenInCity({ headerId: grocery }, "pune")).toBe(true);
    expect(await isProductHiddenInCity({ subcategoryId: { _id: atta } }, "pune")).toBe(true);
    expect(await isProductHiddenInCity({ headerId: grocery }, "kolhapur")).toBe(false);
    expect(await isProductHiddenInCity({ headerId: chicken }, "pune")).toBe(false);
  });

  it("drops hidden branches from the category tree", async () => {
    const hidden = await getHiddenCategoryIds("pune");
    const tree = [
      { _id: grocery, children: [{ _id: atta }] },
      { _id: chicken, children: [] },
    ];
    expect(filterCategoryTree(tree, hidden).map((c) => String(c._id))).toEqual([String(chicken)]);
  });

  it("builds a per-store product filter", async () => {
    const filter = await buildCityCategoryFilter([String(kolhapurStore), String(puneStore)]);
    const [k, p] = filter.$or;
    expect(String(k.sellerId)).toBe(String(kolhapurStore));
    expect(k.headerId).toBeUndefined();
    expect(String(p.sellerId)).toBe(String(puneStore));
    expect(p.headerId.$nin.map(String).sort()).toEqual([String(grocery), String(atta)].sort());
  });

  it("adds no filter when no category is city-limited", async () => {
    clearCategoryCityCache();
    Category.find.mockReturnValue(lean([{ _id: chicken, parentId: null, cities: [] }]));
    expect(await buildCityCategoryFilter([String(puneStore)])).toBeNull();
    expect((await getHiddenCategoryIds("pune")).size).toBe(0);
  });
});
