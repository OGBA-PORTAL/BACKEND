import express from 'express';
import * as ctrl from '../controllers/organisation.controller.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(protect);

// The association manages organisations. Money-related settings (the fee per head) are the system admin's alone.
router.get('/', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), ctrl.list);
router.post('/', restrictTo('SYSTEM_ADMIN'), validate({ body: v.createOrganisationBody }), ctrl.create);
router.patch(
    '/:id',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.updateOrganisationBody }),
    ctrl.update,
);
router.post(
    '/:id/admins',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.orgAdminBody }),
    ctrl.addAdmin,
);

export default router;
