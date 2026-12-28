import express from 'express';
import * as reportController from '../controllers/report.controller.js';
import * as paymentReport from '../controllers/paymentReport.controller.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(protect);

// Global Admins
router.get('/global', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), reportController.getGlobalReport);

// Payments: every stream, with the gateway's charges. Read by the association; only the system admin sets the rate.
router.get(
    '/payments',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ query: v.paymentReportQuery }),
    paymentReport.getPaymentReport,
);
router.put(
    '/payments/rule',
    restrictTo('SYSTEM_ADMIN'),
    validate({ body: v.gatewayRuleBody }),
    paymentReport.putGatewayRule,
);
router.patch(
    '/payments/:id/gateway-fee',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.receiptParams, body: v.gatewayFeeBody }),
    paymentReport.patchGatewayFee,
);

router.post(
    '/withdrawals',
    restrictTo('SYSTEM_ADMIN'),
    validate({ body: v.withdrawalBody }),
    paymentReport.postWithdrawal,
);
router.delete(
    '/withdrawals/:id',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.receiptParams }),
    paymentReport.deleteWithdrawal,
);

// Church Admins
router.get('/church', restrictTo('CHURCH_ADMIN'), reportController.getChurchReport);

export default router;
