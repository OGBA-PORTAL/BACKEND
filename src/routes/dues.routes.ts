import express from 'express';
import * as ctrl from '../controllers/dues.controller.js';
import * as auth from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(auth.protect);

const association = auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER');
const executives = auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN');

router.get('/', executives, ctrl.listDues);
router.post('/', association, validate({ body: v.createDuesYearBody }), ctrl.createDuesYear);
router.put('/:id/amounts', association, validate({ params: v.idParams, body: v.setDuesAmountsBody }), ctrl.setAmounts);
router.get('/:id', executives, validate({ params: v.idParams }), ctrl.getDuesYear);
router.patch(
    '/rows/:rowId',
    association,
    validate({ params: v.duesRowParams, body: v.adjustDuesBody }),
    ctrl.adjustDues,
);
router.post(
    '/rows/:rowId/payments',
    association,
    validate({ params: v.duesRowParams, body: v.duesPaymentBody }),
    ctrl.recordDuesPayment,
);
router.patch(
    '/rows/:rowId/allow-exams',
    association,
    validate({ params: v.duesRowParams, body: v.allowExamsBody }),
    ctrl.allowExams,
);
router.get('/rows/:rowId/payments', association, validate({ params: v.duesRowParams }), ctrl.listDuesPayments);

export default router;
