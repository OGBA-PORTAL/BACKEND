import express from 'express';
import * as ctrl from '../controllers/orgInvite.controller.js';
import { protect } from '../middleware/authMiddleware.js';
import { selfRegisterLimiter } from '../middleware/rateLimit.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();

// Public: what a candidate sees from the link, and signing up from it
router.get('/:token', validate({ params: v.orgInviteTokenParams }), ctrl.preview);
router.post(
    '/:token/register',
    selfRegisterLimiter,
    validate({ params: v.orgInviteTokenParams, body: v.selfRegisterBody }),
    ctrl.register,
);
// Signed in: an RA (or another organisation's candidate) joins
router.post('/:token/join', protect, validate({ params: v.orgInviteTokenParams }), ctrl.join);

export default router;
