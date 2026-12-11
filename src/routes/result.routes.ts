import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';
import express from 'express';
import * as resultController from '../controllers/result.controller.js';
import * as dashboardController from '../controllers/dashboard.controller.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import { requireAttemptScope } from '../middleware/examScope.js';

const router = express.Router();

router.use(protect);

// --- Student Routes ---
router.get('/my', resultController.getMyResults); // frontend calls /results/my
router.get('/me', resultController.getMyResults); // alias

// --- Admin Routes ---
router.get('/', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'ORG_ADMIN'), resultController.getAllResults);
router.get('/church', restrictTo('CHURCH_ADMIN'), resultController.getChurchResults);
router.get('/admin', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'ORG_ADMIN'), resultController.getAllResults); // alias

router.patch(
    '/bulk-assessment',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ body: v.bulkAssessmentBody }),
    resultController.bulkUpdateAssessments,
);

router.get(
    '/:id',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'ORG_ADMIN', 'CHURCH_ADMIN', 'RA', 'EXTERNAL'),
    requireAttemptScope('id'),
    resultController.getDetailedResult,
);
router.patch(
    '/:id/withhold',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'ORG_ADMIN'),
    requireAttemptScope('id'),
    validate({ body: v.withholdBody }),
    resultController.toggleWithhold,
);
router.patch(
    '/:id/assessment',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    requireAttemptScope('id'),
    validate({ body: v.assessmentBody }),
    resultController.updateAssessment,
);
router.delete(
    '/:id',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    requireAttemptScope('id'),
    resultController.deleteResult,
);

// --- Dashboard Stats ---
router.get(
    '/dashboard/stats',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    dashboardController.getDashboardStats,
);

export default router;
