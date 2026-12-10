import express from 'express';
import * as ctrl from '../controllers/programme.controller.js';
import * as auth from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validate.js';
import * as v from '../validation/schemas.js';

const router = express.Router();
router.use(auth.protect);

const association = auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER');
const executives = auth.restrictTo('SYSTEM_ADMIN', 'ASSOCIATION_OFFICER', 'CHURCH_ADMIN');

router.get('/', ctrl.listProgrammes);
router.post('/', association, validate({ body: v.createProgrammeBody }), ctrl.createProgramme);

router.get('/:id', validate({ params: v.idParams }), ctrl.getProgrammeHandler);
router.patch('/:id', association, validate({ params: v.idParams, body: v.updateProgrammeBody }), ctrl.updateProgramme);
router.delete('/:id', association, validate({ params: v.idParams }), ctrl.deleteProgramme);
router.post(
    '/:id/image',
    association,
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '3mb' }),
    validate({ params: v.idParams }),
    ctrl.uploadImage,
);

// Members register themselves; church admins and officers register others (scoped in the controller)
router.post(
    '/:id/register',
    validate({ params: v.idParams, body: v.registerProgrammeBody }),
    ctrl.registerForProgramme,
);
router.patch(
    '/:id/registrations/:userId/responses',
    validate({ params: v.programmeMemberParams, body: v.updateResponsesBody }),
    ctrl.updateResponses,
);
router.delete('/:id/registrations/:userId', validate({ params: v.programmeMemberParams }), ctrl.unregister);

router.get(
    '/:id/registrations',
    executives,
    validate({ params: v.idParams, query: v.programmeRegistrationsQuery }),
    ctrl.listRegistrations,
);
router.get(
    '/:id/report',
    executives,
    validate({ params: v.idParams, query: v.programmeRegistrationsQuery }),
    ctrl.programmeReport,
);
router.patch(
    '/:id/registrations/:userId/payment',
    executives,
    validate({ params: v.programmeMemberParams, body: v.recordPaymentBody }),
    ctrl.recordPayment,
);
router.post('/:id/checkin', executives, validate({ params: v.idParams, body: v.checkInBody }), ctrl.checkIn);

router.get('/:id/guests', executives, validate({ params: v.idParams }), ctrl.listGuests);
router.post('/:id/guests', association, validate({ params: v.idParams, body: v.guestsBody }), ctrl.addGuests);
router.delete('/:id/guests/:userId', association, validate({ params: v.programmeMemberParams }), ctrl.removeGuest);

export default router;
