import express from 'express';
import * as ctrl from '../controllers/examFee.controller.js';
import * as auth from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(auth.protect);
router.use(auth.blockOrgRoles); // association members only

// Who may pay for whom is decided in the service: a member for themself, a church admin for their church.
router.get(
    '/',
    auth.restrictTo('CHURCH_ADMIN', 'SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ query: v.examFeesQuery }),
    ctrl.list,
);
router.get(
    '/paid',
    auth.restrictTo('CHURCH_ADMIN', 'SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ query: v.examFeesQuery }),
    ctrl.paid,
);
router.get('/status', auth.restrictTo('CHURCH_ADMIN', 'SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), ctrl.statuses);
router.post('/pay', validate({ body: v.examFeeUsersBody }), ctrl.pay);
router.post(
    '/record',
    auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ body: v.examFeeUsersBody }),
    ctrl.record,
);
router.patch(
    '/:userId/allow',
    auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ params: v.examFeeUserParams, body: v.allowExamsBody }),
    ctrl.allow,
);
router.get('/rates', ctrl.rates);
router.patch(
    '/rates/:id',
    auth.restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.examFeeRateBody }),
    ctrl.changeRate,
);

export default router;
