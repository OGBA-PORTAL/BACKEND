import express from 'express';
import * as ctrl from '../controllers/payment.controller.js';
import * as auth from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(auth.protect);

// Who may pay what is decided in the service (a member pays their own fee, a church admin their church's)
router.post(
    '/dues/:id',
    auth.blockOrgRoles,
    validate({ params: v.idParams, body: v.startPaymentBody }),
    ctrl.startFor('DUES'),
);
router.post(
    '/registrations/:id',
    auth.blockOrgRoles,
    validate({ params: v.idParams, body: v.startPaymentBody }),
    ctrl.startFor('REGISTRATION'),
);
router.post(
    '/teams/:id',
    auth.blockOrgRoles,
    validate({ params: v.idParams, body: v.startPaymentBody }),
    ctrl.startFor('TEAM'),
);
router.get('/status', validate({ query: v.paymentStatusQuery }), ctrl.getStatus);
router.get('/mine', ctrl.listMine);
router.get('/:id/receipt', validate({ params: v.receiptParams }), ctrl.getReceipt);
const association = auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER');
router.get('/review', association, ctrl.listForReview);
router.post(
    '/:id/resolve',
    association,
    validate({ params: v.receiptParams, body: v.resolveReviewBody }),
    ctrl.resolveReview,
);

export default router;
