import { Request, Response } from 'express';
import * as svc from '../services/orgInvite.service.js';
import { applyPromotions, buildPromotionPlan } from '../services/promotion.service.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { catchAsync } from '../utils/catchAsync.js';

const orgId = (req: Request) => String(req.params.id);
const audit = (req: Request, action: string, details: object = {}) =>
    logAudit({ userId: req.user.id, action, resource: 'organisations', resourceId: orgId(req), details, req });

// ---- public / candidate side ----
export const preview = catchAsync(async (req: Request, res: Response) => {
    const { organisationName } = await svc.resolveInvite(String(req.params.token));
    res.json({ status: 'success', data: { organisationName } });
});
export const register = catchAsync(async (req: Request, res: Response) => {
    const raNumber = await svc.registerOutsider(String(req.params.token), req.body);
    res.status(201).json({ status: 'success', data: { raNumber } });
});
export const join = catchAsync(async (req: Request, res: Response) => {
    if (req.user.role === 'ORG_ADMIN') throw new AppError('Organisation admins cannot join as candidates.', 403);
    const data = await svc.joinAsMember(String(req.params.token), req.user.id);
    res.json({ status: 'success', data });
});

// ---- organisation admin side ----
export const mine = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: { organisations: await svc.myOrganisations(req.user.orgAdminOf ?? []) } });
});
export const getInvite = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: { token: (await svc.getActiveInvite(orgId(req)))?.token ?? null } });
});
export const rotateInvite = catchAsync(async (req: Request, res: Response) => {
    const token = await svc.rotateInvite(orgId(req), req.user.id);
    await audit(req, 'ORG_INVITE_ROTATE');
    res.status(201).json({ status: 'success', data: { token } });
});
export const revokeInvite = catchAsync(async (req: Request, res: Response) => {
    await svc.revokeInvite(orgId(req));
    await audit(req, 'ORG_INVITE_REVOKE');
    res.status(204).end();
});
export const participants = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: { participants: await svc.listParticipants(orgId(req)) } });
});
export const resetPassword = catchAsync(async (req: Request, res: Response) => {
    const tempPassword = await svc.resetOutsiderPassword(orgId(req), String(req.params.userId));
    await audit(req, 'ORG_PARTICIPANT_RESET', { userId: req.params.userId });
    res.json({ status: 'success', data: { tempPassword } });
});
export const remove = catchAsync(async (req: Request, res: Response) => {
    const outcome = await svc.removeParticipant(orgId(req), String(req.params.userId));
    await audit(req, 'ORG_PARTICIPANT_REMOVE', { userId: req.params.userId, outcome });
    res.json({ status: 'success', data: { outcome } });
});
export const removeAdmin = catchAsync(async (req: Request, res: Response) => {
    const outcome = await svc.removeParticipant(orgId(req), String(req.params.userId), { admin: true });
    await audit(req, 'ORG_ADMIN_REMOVE', { userId: req.params.userId, outcome });
    res.json({ status: 'success', data: { outcome } });
});
export const setRank = catchAsync(async (req: Request, res: Response) => {
    await svc.setParticipantRank(orgId(req), String(req.params.userId), req.body.rankId);
    await audit(req, 'ORG_PARTICIPANT_RANK', { userId: req.params.userId, rankId: req.body.rankId });
    res.json({ status: 'success' });
});

/** Outside candidates who passed this organisation's ranked exams and are ready to move up a rank. */
export const previewPromotions = catchAsync(async (req: Request, res: Response) => {
    const { lines, skipped } = await buildPromotionPlan(orgId(req));
    res.json({
        status: 'success',
        data: {
            promotions: lines,
            skipped: {
                alreadyPromoted: skipped.filter((s) => s.reason === 'NOT_NEXT_RANK').length,
                notFinal: skipped.filter((s) => s.reason === 'NOT_FINAL').length,
                withheldOrUnreleased: skipped.filter((s) => s.reason === 'WITHHELD' || s.reason === 'NOT_RELEASED')
                    .length,
            },
        },
    });
});
export const runPromotions = catchAsync(async (req: Request, res: Response) => {
    const { lines } = await buildPromotionPlan(orgId(req));
    const done = await applyPromotions(lines, { programmeId: null, programmeTitle: 'your exam', actorId: req.user.id });
    await audit(req, 'ORG_RANK_PROMOTIONS', { promoted: done.length, userIds: done.map((d) => d.userId) });
    res.json({ status: 'success', data: { promoted: done.length } });
});
