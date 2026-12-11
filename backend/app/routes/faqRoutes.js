import express from 'express';
import { getFAQs, createFAQ, updateFAQ, deleteFAQ } from '../controller/faqController.js';
import { verifyToken, requireAdminPermission } from '../middleware/authMiddleware.js';
import { ADMIN_PERMISSIONS } from '../constants/rbac.js';

const router = express.Router();
const canManage = [verifyToken, requireAdminPermission(ADMIN_PERMISSIONS.MARKETING_MANAGE)];

// Reading is public (customer and delivery apps)
router.get('/', getFAQs);
router.get('/:id', getFAQs); // Generic get by id if needed

// Writing is admin only. This router is also mounted at /public/faqs,
// so the guard has to be on the routes themselves.
router.post('/', canManage, createFAQ);
router.put('/:id', canManage, updateFAQ);
router.delete('/:id', canManage, deleteFAQ);

export default router;
