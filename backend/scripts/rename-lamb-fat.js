import dotenv from "dotenv";
import connectDB from "../app/dbConfig/dbConfig.js";
import Product from "../app/models/product.js";

dotenv.config();

async function renameLambFatProducts() {
  await connectDB();

  const products = await Product.find({ name: /\blamb\s+fat\b/i }).select("_id name").lean();
  console.log(`Found ${products.length} product(s) matching "Lamb Fat".`);

  let updatedCount = 0;
  for (const product of products) {
    const nextName = String(product.name)
      .replace(/\blamb\s+/gi, "")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (nextName && nextName !== product.name) {
      await Product.updateOne({ _id: product._id }, { $set: { name: nextName } });
      updatedCount += 1;
      console.log(`Renamed: "${product.name}" -> "${nextName}" (${product._id})`);
    }
  }

  console.log(`Done. Updated ${updatedCount} product(s).`);
  process.exit(0);
}

renameLambFatProducts().catch((err) => {
  console.error("[rename-lamb-fat] Failed:", err);
  process.exit(1);
});
