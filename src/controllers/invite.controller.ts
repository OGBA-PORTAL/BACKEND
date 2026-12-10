import { NextFunction, Request, Response } from 'express';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import * as invites from '../services/invite.service.js';

const ownChurch = (req: Request, next: NextFunction) => {
    if (!req.user.churchId) {
        next(new AppError('Your account is not linked to a church.', 400));
        return null;
    }
    return req.user.churchId;
};

export const getMyInvite = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const churchId = ownChurch(req, next);
    if (!churchId) return;
    res.json({ status: 'success', data: { token: (await invites.getActiveInvite(churchId))?.token ?? null } });
});

export const rotateMyInvite = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const churchId = ownChurch(req, next);
    if (!churchId) return;
    const token = await invites.rotateInvite(churchId, req.user.id);
    await logAudit({
        userId: req.user.id,
        action: 'ROTATE_INVITE',
        resource: 'church_invites',
        details: { churchId },
        req,
    });
    res.status(201).json({ status: 'success', data: { token } });
});

export const revokeMyInvite = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const churchId = ownChurch(req, next);
    if (!churchId) return;
    await invites.revokeInvite(churchId);
    await logAudit({
        userId: req.user.id,
        action: 'REVOKE_INVITE',
        resource: 'church_invites',
        details: { churchId },
        req,
    });
    res.status(204).end();
});

export const previewInvite = catchAsync(async (req: Request, res: Response) => {
    const { churchName } = await invites.resolveInvite(String(req.params.token));
    res.json({ status: 'success', data: { churchName } });
});

export const selfRegisterHandler = catchAsync(async (req: Request, res: Response) => {
    const raNumber = await invites.selfRegister(String(req.params.token), req.body);
    res.status(201).json({ status: 'success', data: { raNumber } });
});
