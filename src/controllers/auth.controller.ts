import { Request, Response, NextFunction } from 'express';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { authService } from '../services/auth.service.js';
import { NotificationService } from '../services/notification.service.js';
import { endSessionCookie, startSession } from '../services/token.service.js';
import { revokeByToken } from '../services/session.service.js';
import { canAssignRole } from '../domain/roles.js';

const createSendToken = async (
    user: { id: string; password?: unknown } & Record<string, unknown>,
    statusCode: number,
    req: Request,
    res: Response,
) => {
    const token = await startSession(req, res, user.id);

    // Nothing secret or internal goes to the browser
    user.password = undefined;
    user.failedLoginCount = undefined;
    user.lastFailedAt = undefined;
    user.lockedUntil = undefined;

    res.status(statusCode).json({
        status: 'success',
        token,
        data: {
            user,
        },
    });
};

export const signup = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    // Church Admins can only register members of their own church
    if (req.user.role === 'CHURCH_ADMIN') {
        if (req.body.churchId && req.body.churchId !== req.user.churchId) {
            return next(new AppError('Church Admins can only register users for their own church', 403));
        }
        req.body.churchId = req.user.churchId;
    }

    // Callers may only create accounts below their own role (e.g. an officer cannot mint a System Admin)
    const requestedRole = req.body.role || 'RA';
    if (!canAssignRole(req.user, requestedRole)) {
        return next(
            new AppError(
                `You do not have permission to create a ${String(requestedRole).replace(/_/g, ' ')} account`,
                403,
            ),
        );
    }
    req.body.role = requestedRole;

    const newUser = await authService.signup(req.body);

    if (newUser.churchId) {
        NotificationService.notifyChurchAdmins(
            newUser.churchId,
            'New Member Registration',
            `${newUser.firstName} ${newUser.lastName} has just registered as a member.`,
            'SUCCESS',
        );
    }

    // An admin creating an account must not receive a session for it (B8)
    newUser.password = undefined;
    res.status(201).json({ status: 'success', data: { user: newUser } });
});

export const login = catchAsync(async (req: Request, res: Response) => {
    const { raNumber, password } = req.body;
    const user = await authService.login(raNumber, password);
    await createSendToken(user, 200, req, res);
});

/** Ends the session on the server too, so a copied cookie stops working the moment someone signs out. */
export const logout = catchAsync(async (req: Request, res: Response) => {
    const cookie: string | undefined = req.cookies?.sid;
    if (cookie) await revokeByToken(cookie);
    endSessionCookie(res);
    res.status(200).json({ status: 'success' });
});
