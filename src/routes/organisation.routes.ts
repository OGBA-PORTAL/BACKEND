import express from 'express';
import * as ctrl from '../controllers/organisation.controller.js';
import * as invites from '../controllers/orgInvite.controller.js';
import { protect, restrictTo } from '../middleware/authMiddleware.js';
import { requireOrgAdmin } from '../middleware/examScope.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(protect);

// The association manages organisations. Money-related settings (the fee per head) are the system admin's alone.
router.get('/', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), ctrl.list);

// An organisation's own admins (and the system admin) run its invite link and its candidates.
router.get('/mine', restrictTo('ORG_ADMIN'), invites.mine);
router.get('/earnings', restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER'), ctrl.earnings);
const orgStaff = [restrictTo('SYSTEM_ADMIN', 'ORG_ADMIN'), requireOrgAdmin('id')];
router.get('/:id/money', ...orgStaff, validate({ params: v.idParams }), ctrl.moneyOf);
router.delete('/:id', restrictTo('SYSTEM_ADMIN'), validate({ params: v.idParams }), ctrl.remove);
router.post(
    '/:id/payouts',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.payoutBody }),
    ctrl.payout,
);
router.get('/:id/invite', ...orgStaff, validate({ params: v.idParams }), invites.getInvite);
router.post('/:id/invite', ...orgStaff, validate({ params: v.idParams }), invites.rotateInvite);
router.delete('/:id/invite', ...orgStaff, validate({ params: v.idParams }), invites.revokeInvite);
router.get('/:id/participants', ...orgStaff, validate({ params: v.idParams }), invites.participants);
router.post(
    '/:id/participants/:userId/reset-password',
    ...orgStaff,
    validate({ params: v.orgParticipantParams }),
    invites.resetPassword,
);
router.delete('/:id/participants/:userId', ...orgStaff, validate({ params: v.orgParticipantParams }), invites.remove);
router.patch(
    '/:id/participants/:userId',
    ...orgStaff,
    validate({ params: v.orgParticipantParams, body: v.participantRankBody }),
    invites.setRank,
);
router.delete(
    '/:id/admins/:userId',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.orgParticipantParams }),
    invites.removeAdmin,
);
router.get('/:id/promotions/preview', ...orgStaff, validate({ params: v.idParams }), invites.previewPromotions);
router.post('/:id/promotions', ...orgStaff, validate({ params: v.idParams }), invites.runPromotions);
router.post('/', restrictTo('SYSTEM_ADMIN'), validate({ body: v.createOrganisationBody }), ctrl.create);
router.patch(
    '/:id',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.updateOrganisationBody }),
    ctrl.update,
);
router.post(
    '/:id/admins',
    restrictTo('SYSTEM_ADMIN'),
    validate({ params: v.idParams, body: v.orgAdminBody }),
    ctrl.addAdmin,
);

export default router;
