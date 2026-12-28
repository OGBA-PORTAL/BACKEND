import { NextFunction, Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { supabase } from '../config/supabase.js';
import { passwordProblem } from '../domain/passwords.js';
import { revokeAllSessions } from '../services/session.service.js';
import { isOrgRole } from '../domain/roles.js';
import { organisationBadges } from '../services/orgMembership.service.js';
import { startSession } from '../services/token.service.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';

// Self-service: the signed-in user's own profile and password.

// GET /users/me
export const getMe = catchAsync(async (req: Request, res: Response) => {
    // Outside accounts have no church or rank: the organisation (and their role in it) is their badge
    const organisations = isOrgRole(req.user.role) ? await organisationBadges(req.user.id) : undefined;
    res.status(200).json({
        status: 'success',
        data: { user: organisations ? { ...req.user, organisations } : req.user },
    });
});

// PATCH /users/me
export const updateMe = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { firstName, lastName } = req.body;

    const { data: updated, error } = await supabase
        .from('users')
        .update({ firstName, lastName })
        .eq('id', req.user.id)
        .select('id, raNumber, firstName, lastName, role, status, churchId, rankId')
        .single();

    if (error) return next(new AppError(error.message, 500));

    res.status(200).json({
        status: 'success',
        data: { user: updated },
    });
});

// PATCH /users/me/password
export const changeMyPassword = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { currentPassword, newPassword } = req.body;

    const problem = passwordProblem(req.user.role, String(newPassword ?? ''), req.user);
    if (problem) return next(new AppError(problem, 400));

    // Fetch user with password
    const { data: user, error } = await supabase.from('users').select('id, password').eq('id', req.user.id).single();

    if (error || !user) return next(new AppError('User not found', 404));

    // Verify current password
    const isCorrect = await bcrypt.compare(currentPassword, user.password);
    if (!isCorrect) return next(new AppError('Current password is incorrect', 401));

    // Hash new password
    const hashed = await bcrypt.hash(newPassword, 12);

    const { error: updateError } = await supabase
        .from('users')
        .update({ password: hashed, passwordChangedAt: new Date().toISOString(), mustChangePassword: false })
        .eq('id', req.user.id);

    if (updateError) return next(new AppError(updateError.message, 500));

    // Every older token is now invalid (see authMiddleware); hand the user a fresh one so they stay signed in here.
    await revokeAllSessions(req.user.id);
    const token = await startSession(req, res, req.user.id);
    res.status(200).json({ status: 'success', message: 'Password updated successfully', token });
});
