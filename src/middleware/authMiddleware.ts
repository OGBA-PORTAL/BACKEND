import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';
import { isOrgRole } from '../domain/roles.js';
import { membershipsOf } from '../services/orgMembership.service.js';
import type { AuthUser } from '../types/auth.js';

const PASSWORD_CHANGE_ALLOWED = new Set(['/api/users/me', '/api/users/me/password']);

export const protect = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    // 1) Getting token and check of it's there
    let token;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        token = req.headers.authorization.split(' ')[1];
    } else if (req.cookies.jwt) {
        token = req.cookies.jwt;
    }

    if (!token) {
        return next(new AppError('You are not logged in! Please log in to get access.', 401));
    }

    // 2) Verification token
    const decoded = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;

    // 3) Check if user still exists
    const { data: currentUser, error } = await supabase
        .from('users')
        .select(
            'id, raNumber, firstName, lastName, role, status, churchId, rankId, passwordChangedAt, mustChangePassword, churches(name, code), ranks(name, level)',
        )
        .eq('id', decoded.id)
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

        // decoded.iat is in seconds
        if ((decoded.iat as number) < changedTimestamp) {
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
