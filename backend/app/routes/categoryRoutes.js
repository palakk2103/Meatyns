import express from "express";
import {
    getCategories,
    createCategory,
    updateCategory,
    deleteCategory,
    deleteBulkCategories,
    deleteAllCategories,
    getStoreCities
} from "../controller/categoryController.js";
import { verifyToken, allowRoles } from "../middleware/authMiddleware.js";
import multer from "multer";

const storage = multer.memoryStorage();
const upload = multer({ storage });

const router = express.Router();

// Public route to get categories
router.get("/", getCategories);

// Admin: store cities for the "sold in cities" picker
router.get("/store-cities", verifyToken, allowRoles("admin"), getStoreCities);

// Admin only routes
router.post(
    "/",
    verifyToken,
    allowRoles("admin"),
    upload.single("image"),
    createCategory
);

router.put(
    "/:id",
    verifyToken,
    allowRoles("admin"),
    upload.single("image"),
    updateCategory
);

router.delete(
    "/bulk",
    verifyToken,
    allowRoles("admin"),
    deleteBulkCategories
);

router.delete(
    "/all",
    verifyToken,
    allowRoles("admin"),
    deleteAllCategories
);

router.delete(
    "/:id",
    verifyToken,
    allowRoles("admin"),
    deleteCategory
);

export default router;
