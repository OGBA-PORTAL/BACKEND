import express from 'express';
import * as ctrl from '../controllers/invite.controller.js';
import * as authMiddleware from '../middleware/authMiddleware.js';
import { selfRegisterLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();

// Church admin manages their own church's link
router.use('/mine', authMiddleware.protect, authMiddleware.restrictTo('CHURCH_ADMIN'));
router.get('/mine', ctrl.getMyInvite);
router.post('/mine', ctrl.rotateMyInvite);
router.delete('/mine', ctrl.revokeMyInvite);

// Public: what the registration page uses
router.get('/:token', ctrl.previewInvite);
router.post('/:token/register', selfRegisterLimiter, validate({ body: v.selfRegisterBody }), ctrl.selfRegisterHandler);

export default router;
