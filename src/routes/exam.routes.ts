import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';
import express from 'express';
import * as examController from '../controllers/exam.controller.js';
import * as questionController from '../controllers/question.controller.js';
import * as proctorController from '../controllers/proctor.controller.js';
import * as attemptController from '../controllers/attempt.controller.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import { requireAttemptScope, requireExamScope } from '../middleware/examScope.js';

const router = express.Router();

/** Exam staff: association staff on association exams, an organisation's admins on theirs (see requireExamScope). */
const staff = restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'ORG_ADMIN');
const ownsExam = requireExamScope('id');
const ownsExamParam = requireExamScope('examId');

// Protect all routes
router.use(protect);

// --- Student: list published exams ---
router.get('/published', examController.getPublishedExams);

// --- Admin / Assoc Routes ---
router
    .route('/')
    .get(staff, examController.getAllExams)
    .post(staff, validate({ body: v.createExamBody }), examController.createExam);

// --- Student Attempt Routes ---
// POST /exams/:examId/attempt is dynamic, but these exact paths must be first
router.patch(
    '/save',
    restrictTo('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN', 'EXTERNAL'),
    validate({ body: v.saveProgressBody }),
    attemptController.saveProgress,
);
router.post(
    '/submit',
    restrictTo('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN', 'EXTERNAL'),
    validate({ body: v.submitAttemptBody }),
    attemptController.submitAttempt,
);
// Monitoring: the browser reports events; reviewers read the timeline
router.post(
    '/attempts/:attemptId/proctor',
    restrictTo('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN', 'EXTERNAL'),
    validate({ params: v.attemptIdParams, body: v.proctorEventBody }),
    proctorController.recordEvent,
);
router.get(
    '/attempts/:attemptId/proctor',
    restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN', 'ORG_ADMIN'),
    requireAttemptScope('attemptId'),
    validate({ params: v.attemptIdParams }),
    proctorController.reviewAttempt,
);
router.post('/start', validate({ body: v.startAttemptBody }), attemptController.startAttempt); // Legacy

router
    .route('/:id')
    .get(staff, ownsExam, examController.getExam)
    .patch(staff, ownsExam, validate({ body: v.updateExamBody }), examController.updateExam)
    .delete(staff, ownsExam, examController.deleteExam);

// Publish via status PATCH (frontend sends PATCH /exams/:id/status)
router
    .route('/:id/status')
    .patch(staff, ownsExam, validate({ body: v.examStatusBody }), examController.updateExamStatus);

// Legacy publish route (keep for backward compat)
router.route('/:id/publish').patch(staff, ownsExam, examController.publishExam);

// Release results for a specific exam
router.route('/:id/release').patch(staff, ownsExam, examController.releaseExamResults);

// Retract results for a specific exam
router.route('/:id/retract').patch(staff, ownsExam, examController.retractExamResults);

// Get specific exam status (allow RA so students can poll it)
router.route('/:id/status').get(examController.getExamStatus);

// --- Question Management ---
router
    .route('/:examId/questions')
    .get(staff, ownsExamParam, questionController.getExamQuestions)
    .delete(staff, ownsExamParam, questionController.clearQuestions)
    .post(staff, ownsExamParam, validate({ body: v.questionBody }), questionController.addQuestion);

// Batch Import Questions (CSV support)
router.post(
    '/:examId/questions/batch',
    staff,
    ownsExamParam,
    validate({ body: v.batchQuestionsBody }),
    questionController.batchAddQuestions,
);

// Delete a specific question
router.route('/:examId/questions/:id').delete(staff, ownsExamParam, questionController.deleteQuestion);

// Pay for an organisation's exam (the price and split are worked out on the server)
router.post(
    '/:examId/pay',
    restrictTo('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN', 'EXTERNAL'),
    validate({ body: v.startPaymentBody }),
    examController.payForExam,
);

// --- Student Attempt Routes (Dynamic) ---
// POST /exams/:examId/attempt — start or resume
router.post(
    '/:examId/attempt',
    restrictTo('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN', 'EXTERNAL'),
    attemptController.startAttemptByExamId,
);

export default router;
