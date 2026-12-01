// Adds the "Masala & Spice Mixes" header, its category and 3 masala products for every approved seller.
//   node scratch/add_masala_products.mjs <imageDir>           dry run
//   node scratch/add_masala_products.mjs <imageDir> --apply   write to the DB (LIVE)
// Only creates what is missing; never edits or deletes existing documents.
import dns from "dns"; dns.setServers(["8.8.8.8", "1.1.1.1"]);
import fs from "fs";
import path from "path";
import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();
const { default: Category } = await import("../app/models/category.js");
const { default: Product } = await import("../app/models/product.js");
const { default: Seller } = await import("../app/models/seller.js");
const { uploadToCloudinary } = await import("../app/services/mediaService.js");
const { invalidate } = await import("../app/services/cacheService.js");

const APPLY = process.argv.includes("--apply");
const IMAGE_DIR = process.argv[2];
const PRIMARY_SELLER_ID = "6a61c24736109852f8dac028";
const HEADER_NAME = "Masala & Spice Mixes";
const CATEGORY_NAME = "Masala & Spices";
const SUBCATEGORY_NAME = "Masala Sachets"; // products require a level-3 subcategory

// Created in reverse of the wanted sequence (Mutton, Chicken, Biryani):
// the default product sort is newest first.
const PRODUCTS = [
  {
    name: "Biryani Masala", file: "img1.png", slug: "meatyns-biryani-masala", sku: "masala-biryani",
    metaTitle: "Meatyns Biryani Masala | Authentic Biryani Flavour",
    metaDescription: "Make delicious, flavourful biryani at home with Meatyns Biryani Masala. Add rich aroma and taste to your favourite biryani recipes.",
    description: "Bring the joy of delicious biryani to your kitchen with Meatyns Biryani Masala. Specially presented for biryani lovers, this masala adds a rich flavour and inviting aroma to your favourite biryani preparations.\n\nWhether you're preparing chicken biryani or creating a special family feast, Meatyns Biryani Masala makes every biryani moment more flavourful.\n\nMeatyns Biryani Masala – Make Every Biryani Special!",
    seoKeywords: ["Meatyns Biryani Masala", "Biryani Masala", "Chicken Biryani Masala", "Biryani Spice Mix", "Biryani Masala Online", "Masala for Homemade Biryani", "Indian Biryani Masala", "Meatyns Masala"],
  },
  {
    name: "Chicken Masala", file: "img2.png", slug: "meatyns-chicken-masala", sku: "masala-chicken",
    metaTitle: "Meatyns Chicken Masala | Delicious Chicken Curry",
    metaDescription: "Prepare tasty chicken curry at home with Meatyns Chicken Masala. Add flavour and aroma to your favourite chicken recipes.",
    description: "Give your homemade chicken recipes a delicious touch with Meatyns Chicken Masala. Made for chicken lovers, this masala is a convenient choice for preparing flavourful chicken dishes for everyday meals and special occasions.\n\nUse it to prepare chicken curry, chicken gravy and other favourite chicken recipes. Make your family meals more exciting with the taste of Meatyns.\n\nMeatyns Chicken Masala – Add More Flavour to Every Meal!",
    seoKeywords: ["Meatyns Chicken Masala", "Chicken Masala", "Chicken Curry Masala", "Chicken Gravy Masala", "Chicken Spice Mix", "Chicken Masala Online", "Indian Chicken Masala", "Masala for Chicken Curry", "Meatyns Masala"],
  },
  {
    name: "Mutton Masala", file: "img3.png", slug: "meatyns-mutton-masala", sku: "masala-mutton",
    metaTitle: "Meatyns Mutton Masala | Rich & Flavourful Curry",
    metaDescription: "Prepare delicious mutton curry with Meatyns Mutton Masala. Add rich flavour and aroma to your favourite mutton recipes at home.",
    description: "Make your mutton dishes more flavourful with Meatyns Mutton Masala. Created for those who love rich and satisfying mutton preparations, this masala is a convenient addition to your everyday cooking.\n\nFrom traditional mutton curry to special Sunday meals and festive recipes, Meatyns Mutton Masala helps bring an appetising touch to your favourite dishes.\n\nMeatyns Mutton Masala – Bring Home the Taste of a Special Feast!",
    seoKeywords: ["Meatyns Mutton Masala", "Mutton Masala", "Mutton Curry Masala", "Mutton Gravy Masala", "Mutton Spice Mix", "Mutton Masala Online", "Indian Mutton Curry", "Masala for Mutton", "Meatyns Masala"],
  },
];

for (const p of PRODUCTS) {
  if (!IMAGE_DIR || !fs.existsSync(path.join(IMAGE_DIR, p.file))) throw new Error(`Image missing: ${p.file}`);
}

await mongoose.connect(process.env.MONGO_URI);
console.log(APPLY ? "APPLY mode: writing to the database" : "DRY RUN: nothing will be written");

const uploaded = new Map();
async function imageUrl(file) {
  if (!APPLY) return "https://dry-run.invalid/" + file;
  if (!uploaded.has(file)) {
    const url = await uploadToCloudinary(fs.readFileSync(path.join(IMAGE_DIR, file)), "products", { mimeType: "image/png", resourceType: "image" });
    if (!/^https:\/\/res\.cloudinary\.com\//.test(url)) throw new Error(`Unexpected upload URL: ${url}`);
    uploaded.set(file, url);
  }
  return uploaded.get(file);
}

async function ensureCategory(name, type, parentId, slugBase, extra) {
  const found = await Category.findOne({ name, type, parentId });
  if (found) { console.log(`${type} "${name}": exists`); return found; }
  let slug = slugBase, n = 0;
  while (await Category.exists({ slug })) slug = `${slugBase}-${++n}`;
  console.log(`${type} "${name}": ${APPLY ? "creating" : "would create"} (slug ${slug})`);
  if (!APPLY) return { _id: new mongoose.Types.ObjectId() };
  return Category.create({ name, slug, type, parentId, status: "active", ...extra, image: await imageUrl("img3.png") });
}

// 3.5 places the header right after Eggs (3) and before Fish & Seafood (4).
const header = await ensureCategory(HEADER_NAME, "header", null, "masala-spice-mixes", { displayOrder: 3.5, description: "Masala and spice mixes" });
const category = await ensureCategory(CATEGORY_NAME, "category", header._id, "masala-spices", { description: "Masala and spices" });
const subcategory = await ensureCategory(SUBCATEGORY_NAME, "subcategory", category._id, "masala-sachets", {});

const sellers = await Seller.find({ applicationStatus: "approved" }).sort({ createdAt: 1 }).select("_id shopName").lean();
let created = 0;
for (const p of PRODUCTS) {
  for (const s of sellers) {
    const suffix = String(s._id) === PRIMARY_SELLER_ID ? "" : `-${String(s._id).slice(-6)}`;
    const slug = `${p.slug}${suffix}`;
    const sku = `${p.sku}${suffix}`;
    if (await Product.exists({ $or: [{ sellerId: s._id, name: p.name }, { slug }, { sku }] })) {
      console.log(`  skip ${slug} (exists)`);
      continue;
    }
    if (APPLY) {
      await Product.create({
        name: p.name, slug, sku,
        description: p.description, metaTitle: p.metaTitle, metaDescription: p.metaDescription, seoKeywords: p.seoKeywords,
        price: 10, salePrice: 10, stock: 100, lowStockAlert: 5,
        weight: "1 Sachet", unit: "pack", unitValue: 1,
        mainImage: await imageUrl(p.file),
        headerId: header._id, categoryId: category._id, subcategoryId: subcategory._id, sellerId: s._id,
        status: "active", approvalStatus: "approved", lastSubmittedByRole: "seller",
        variants: [{ name: "1 Sachet", price: 10, salePrice: 10, stock: 100, sku, tieredPricing: [] }],
      });
    }
    created++;
    console.log(`  ${APPLY ? "created" : "would create"} ${slug} -> ${s.shopName}`);
  }
}
console.log(`${APPLY ? "Created" : "Would create"} ${created} product(s) across ${sellers.length} sellers.`);

if (APPLY) {
  for (const key of ["cache:catalog:categories:*", "cache:catalog:productList:*", "cache:search:*"]) {
    await invalidate(key).catch((e) => console.warn("cache invalidation failed:", e.message));
  }
}
await mongoose.disconnect();
process.exit(0);
