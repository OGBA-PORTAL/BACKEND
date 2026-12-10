import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';
import express from 'express';
import * as accountController from '../controllers/account.controller.js';
import * as userController from '../controllers/user.controller.js';
import * as authMiddleware from '../middleware/authMiddleware.js';

const router = express.Router();

// Protect all routes
router.use(authMiddleware.protect);

// --- Current user ---
router.get('/me', accountController.getMe);
router.patch('/me', validate({ body: v.updateMeBody }), accountController.updateMe);
router.patch('/me/password', validate({ body: v.changePasswordBody }), accountController.changeMyPassword);

// --- Admin: list & manage users ---
// --- Admin: list & manage users ---
router.post(
    '/members',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    validate({ body: v.registerMembersBody }),
    userController.registerMembersHandler,
);
router.get(
    '/',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    validate({ query: v.listUsersQuery }),
    userController.getAllUsers,
);
router.get(
    '/stats',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    userController.getUserStats,
);
router.patch(
    '/bulk-status',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    validate({ body: v.bulkStatusBody }),
    userController.bulkUpdateStatus,
);
router.patch(
    '/:id/status',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    validate({ params: v.idParams, body: v.statusBody }),
    userController.updateUserStatus,
);
router.delete('/:id', authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), userController.deleteUser);
router.patch(
    '/:id/role',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ params: v.idParams, body: v.roleBody }),
    userController.updateUserRole,
);
router.patch(
    '/:id/admin',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'),
    validate({ params: v.idParams, body: v.adminEditBody }),
    userController.updateUserAdmin,
);
router.patch(
    '/:id/force-password-reset',
    authMiddleware.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN'),
    validate({ params: v.idParams, body: v.forcePasswordBody }),
    userController.forceResetPassword,
);

export default router;
