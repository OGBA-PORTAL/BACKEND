import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';
import { isOrgRole } from '../domain/roles.js';
import { membershipsOf } from '../services/orgMembership.service.js';
import { resolveSession } from '../services/session.service.js';
import { SESSION_COOKIE } from '../services/token.service.js';
import type { AuthUser } from '../types/auth.js';

const PASSWORD_CHANGE_ALLOWED = new Set(['/api/users/me', '/api/users/me/password']);

export const protect = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    // 1) Find the credential: the session cookie first, then a Bearer header, then (while allowed) the old jwt cookie
    const sessionCookie: string | undefined = req.cookies?.[SESSION_COOKIE];
    const bearer = req.headers.authorization?.startsWith('Bearer')
        ? req.headers.authorization.split(' ')[1]
        : undefined;
    // An explicit header wins: a page on another site cannot add one, so only cookie-only requests need the CSRF check below
    const token: string | undefined = bearer ?? sessionCookie ?? (env.ALLOW_LEGACY_JWT ? req.cookies?.jwt : undefined);

    if (!token) {
        return next(new AppError('You are not logged in! Please log in to get access.', 401));
    }

    // 2) Resolve who it belongs to. Opaque tokens are server-side sessions; three-part tokens are old JWTs.
    let userId: string;
    let issuedAtSec: number;
    if (token.split('.').length === 3) {
        if (!env.ALLOW_LEGACY_JWT) return next(new AppError('Your session has ended. Please log in again.', 401));
        const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
        userId = decoded.id;
        issuedAtSec = decoded.iat as number;
    } else {
        const session = await resolveSession(token);
        if (!session) return next(new AppError('Your session has ended. Please log in again.', 401));
        // A browser that sends its cookie by itself must also send our header, which other websites cannot add.
        const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        if (!bearer && sessionCookie && unsafe && req.headers['x-requested-with'] !== 'ogba-portal')
            return next(new AppError('This request was blocked. Please reload the page and try again.', 403));
        userId = session.userId;
        issuedAtSec = Math.floor(new Date(session.createdAt).getTime() / 1000);
        req.sessionId = session.id;
    }

    // 3) Check if user still exists
    const { data: currentUser, error } = await supabase
        .from('users')
        .select(
            'id, raNumber, firstName, lastName, role, status, churchId, rankId, passwordChangedAt, mustChangePassword, churches(name, code), ranks(name, level)',
        )
        .eq('id', userId)
        .single();

    if (error || !currentUser) {
        return next(new AppError('The user belonging to this token no longer does exist.', 401));
    }

    if (currentUser.status === 'SUSPENDED') {
        return next(new AppError('Your account has been suspended. Please contact the administration.', 401));
    }

    // 4) Check if user changed password after the token was issued
    if (currentUser.passwordChangedAt) {
        const changedTimestamp = parseInt((new Date(currentUser.passwordChangedAt).getTime() / 1000).toString(), 10);

        if (issuedAtSec < changedTimestamp) {
            return next(new AppError('User recently changed password! Please log in again.', 401));
        }
    }

    // GRANT ACCESS TO PROTECTED ROUTE
    // PostgREST returns many-to-one joins (churches, ranks) as objects; supabase-js's untyped inference says arrays.
    req.user = currentUser as unknown as AuthUser;
    if (isOrgRole(req.user.role)) {
        const m = await membershipsOf(req.user.id);
        req.user.orgAdminOf = m.admin;
        req.user.orgMemberOf = m.member;
    }

    // A member still on their temporary password may only change it (or read who they are).
    if (req.user.mustChangePassword && !PASSWORD_CHANGE_ALLOWED.has(req.originalUrl.split('?')[0].replace(/\/$/, ''))) {
        return next(new AppError('PASSWORD_CHANGE_REQUIRED: please set a new password before continuing.', 403));
    }
    next();
});

export const restrictTo = (...roles: string[]) => {
    return (req: Request, res: Response, next: NextFunction) => {
        // roles ['admin', 'lead-guide']. role='user'
        if (!roles.includes(req.user.role)) {
            return next(new AppError('You do not have permission to perform this action', 403));
        }

        next();
    };
};

/** Keeps outside-organisation accounts (organisation admins, outside candidates) out of association-only features. */
export const blockOrgRoles = (req: Request, _res: Response, next: NextFunction) => {
    if (isOrgRole(req.user.role)) return next(new AppError('You do not have permission to perform this action', 403));
    next();
};
