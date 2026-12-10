import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';
import { loginLimiter } from '../middleware/rateLimit.js';
import express from 'express';
import * as authController from '../controllers/auth.controller.js';
import * as authMiddleware from '../middleware/authMiddleware.js';

const router = express.Router();

const adminOnly = [
    authMiddleware.protect,
    authMiddleware.restrictTo('CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN'),
];

router.post('/signup', ...adminOnly, validate({ body: v.registerBody }), authController.signup);
router.post('/register', ...adminOnly, validate({ body: v.registerBody }), authController.signup); // alias used by frontend
router.post('/login', loginLimiter, validate({ body: v.loginBody }), authController.login);
router.get('/logout', authController.logout);

export default router;
