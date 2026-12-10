import { Request, Response, NextFunction } from 'express';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import { authService } from '../services/auth.service.js';
import { NotificationService } from '../services/notification.service.js';
import { startSession } from '../services/token.service.js';
import { canAssignRole } from '../domain/roles.js';

const createSendToken = (user: { id: string; password?: unknown }, statusCode: number, res: Response) => {
    const token = startSession(res, user.id);

    // Remove password from output
    user.password = undefined;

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
    createSendToken(user, 200, res);
});

export const logout = (req: Request, res: Response) => {
    res.cookie('jwt', 'loggedout', {
        expires: new Date(Date.now() + 10 * 1000),
        httpOnly: true,
    });
    res.status(200).json({ status: 'success' });
};
