import { registerMembers } from '../services/member.service.js';
import { memberStats } from '../services/memberStats.service.js';
import { bulkSetStatus, listUsers, UserListQuery } from '../services/userAdmin.service.js';
import { passwordProblem } from '../domain/passwords.js';
import { revokeAllSessions } from '../services/session.service.js';
import { canAdministerUser, canAssignRole, canManageUser } from '../domain/roles.js';
import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import bcrypt from 'bcrypt';
import { NotificationService } from '../services/notification.service.js';
import { logAudit } from '../utils/auditLogger.js';

// POST /users/members — register one or many members for a church (dry run = preview only)
export const registerMembersHandler = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { members, dryRun } = req.body;
    // Church admins always register for their own church; others must say which church.
    const churchId = req.user.role === 'CHURCH_ADMIN' ? req.user.churchId : req.body.churchId;
    if (!churchId) return next(new AppError('Choose a church to register members for.', 400));

    const result = await registerMembers({ churchId, members, dryRun, registeredBy: req.user.id });

    if (!dryRun) {
        const created = result.rows.filter((r) => r.status === 'created').length;
        await logAudit({
            userId: req.user.id,
            action: 'REGISTER_MEMBERS',
            resource: 'users',
            details: { churchId, created, skipped: result.rows.length - created },
            req,
        });
    }
    res.status(dryRun ? 200 : 201).json({ status: 'success', data: result });
});

// GET /users — Admin: list users the caller may see (filters + optional paging)
export const getAllUsers = catchAsync(async (req: Request, res: Response) => {
    const { users, total, paginate, page, size } = await listUsers(req.user, req.query as UserListQuery);
    res.status(200).json({
        status: 'success',
        results: users.length,
        ...(paginate && { meta: { total, page, pageSize: size } }),
        data: { users },
    });
});

// GET /users/stats — member counts for the caller's scope (church admin: own church; officer: everyone but system admins)
export const getUserStats = catchAsync(async (req: Request, res: Response) => {
    if (req.user.role === 'CHURCH_ADMIN' && !req.user.churchId)
        throw new AppError('You do not belong to a church.', 403);
    const stats = await memberStats({
        churchId: req.user.role === 'CHURCH_ADMIN' ? (req.user.churchId ?? undefined) : undefined,
        excludeRole: req.user.role === 'ASSOCIATION_OFFICER' ? 'SYSTEM_ADMIN' : undefined,
    });
    res.json({ status: 'success', data: stats });
});

// PATCH /users/bulk-status — activate or suspend many members at once
export const bulkUpdateStatus = catchAsync(async (req: Request, res: Response) => {
    const { status, churchId, userIds } = req.body;
    const updatedCount = await bulkSetStatus(req.user, { status, churchId, userIds });
    res.status(200).json({
        status: 'success',
        message:
            updatedCount === 0
                ? 'No users found to update (they may already be in the desired state).'
                : `Successfully ${status === 'SUSPENDED' ? 'suspended' : 'activated'} ${updatedCount} users.`,
        data: { updatedCount },
    });
});

// PATCH /users/:id/status — Admin: activate or suspend
export const updateUserStatus = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { status } = req.body;

    if (!['ACTIVE', 'SUSPENDED', 'PENDING_ACTIVATION'].includes(status)) {
        return next(new AppError('Invalid status value', 400));
    }

    if (id === req.user.id) {
        return next(new AppError('You cannot change your own status', 403));
    }

    const { data: targetUser, error: fetchErr } = await supabase
        .from('users')
        .select('id, role, churchId, status_updated_by')
        .eq('id', id)
        .single();

    if (fetchErr || !targetUser) return next(new AppError('User not found', 404));

    if (!canManageUser(req.user, targetUser)) {
        return next(new AppError('You do not have permission to update the status of this user', 403));
    }

    const { data: updated, error } = await supabase
        .from('users')
        .update({ status, status_updated_by: req.user.id })
        .eq('id', id)
        .select('id, raNumber, firstName, lastName, status')
        .single();

    if (error) return next(new AppError(error.message, 500));

    const isSuspended = status === 'SUSPENDED';
    NotificationService.notifyUser({
        userId: id as string,
        title: isSuspended ? 'Account Suspended' : 'Account Activated',
        message: isSuspended ? 'Your account has been suspended by an administrator.' : 'Your account is now active.',
        type: isSuspended ? 'ALERT' : 'SUCCESS',
    });

    res.status(200).json({
        status: 'success',
        data: { user: updated },
    });
});

// DELETE /users/:id — Admin: permanently delete a user (with strict hierarchy)
export const deleteUser = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;

    if (id === req.user.id) {
        return next(new AppError('You cannot delete your own account', 403));
    }

    // Fetch the target user's role
    const { data: targetUser, error: fetchError } = await supabase
        .from('users')
        .select('id, raNumber, firstName, lastName, role')
        .eq('id', id)
        .single();

    if (fetchError || !targetUser) return next(new AppError('User not found', 404));

    if (!canAdministerUser(req.user, targetUser)) {
        return next(new AppError(`You do not have permission to delete a ${targetUser.role.replace(/_/g, ' ')}`, 403));
    }

    const { error: deleteError } = await supabase.from('users').delete().eq('id', id);
    if (deleteError) return next(new AppError(deleteError.message, 500));

    res.status(200).json({
        status: 'success',
        message: `Account for ${targetUser.firstName} ${targetUser.lastName} has been permanently deleted.`,
    });
});

// PATCH /users/:id/role — Admin: upgrade or downgrade a user's role
export const updateUserRole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { role: newRole } = req.body;

    const validRoles = ['RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER'];
    if (!validRoles.includes(newRole)) {
        return next(new AppError('Invalid role. Cannot assign SYSTEM_ADMIN via this endpoint.', 400));
    }

    if (id === req.user.id) {
        return next(new AppError('You cannot change your own role', 403));
    }

    const { data: targetUser, error: fetchErr } = await supabase
        .from('users')
        .select('id, firstName, lastName, role')
        .eq('id', id)
        .single();

    if (fetchErr || !targetUser) return next(new AppError('User not found', 404));

    if (!canAdministerUser(req.user, targetUser)) {
        return next(new AppError(`You cannot change the role of a ${targetUser.role.replace(/_/g, ' ')}`, 403));
    }
    if (!canAssignRole(req.user, newRole)) {
        return next(new AppError(`You cannot assign the role ${newRole.replace(/_/g, ' ')}`, 403));
    }

    const { data: updated, error } = await supabase
        .from('users')
        .update({ role: newRole })
        .eq('id', id)
        .select('id, raNumber, firstName, lastName, role')
        .single();

    if (error) return next(new AppError(error.message, 500));

    NotificationService.notifyUser({
        userId: id as string,
        title: 'Role Updated',
        message: `Your account role has been updated to ${newRole.replace(/_/g, ' ')}.`,
        type: 'INFO',
    });

    res.status(200).json({
        status: 'success',
        data: { user: updated },
    });
});

// PATCH /users/:id/admin — Admin: Update a member's Name and Rank
export const updateUserAdmin = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { firstName, lastName, rankId } = req.body;

    if (id === req.user.id) {
        return next(new AppError('Please use your own profile settings to update your information.', 400));
    }

    // Fetch the target user's role
    const { data: targetUser, error: fetchError } = await supabase
        .from('users')
        .select('id, role')
        .eq('id', id)
        .single();

    if (fetchError || !targetUser) return next(new AppError('User not found', 404));

    if (!canAdministerUser(req.user, targetUser)) {
        return next(
            new AppError(`You do not have permission to edit a ${targetUser.role.replace(/_/g, ' ')}'s profile`, 403),
        );
    }

    // Build update payload
    const updateData: Record<string, unknown> = {};
    if (firstName) updateData.firstName = firstName;
    if (lastName) updateData.lastName = lastName;
    if (rankId !== undefined) updateData.rankId = rankId;

    if (Object.keys(updateData).length === 0) {
        return res.status(200).json({ status: 'success', message: 'No changes provided.' });
    }

    const { data: updated, error: updateError } = await supabase
        .from('users')
        .update(updateData)
        .eq('id', id)
        .select(
            `
            id, raNumber, firstName, lastName, role, status, churchId, rankId, createdAt,
            churches (id, name, code),
            ranks (id, name, level)
        `,
        )
        .single();

    if (updateError) return next(new AppError(updateError.message, 500));

    NotificationService.notifyUser({
        userId: id as string,
        title: 'Profile Record Updated',
        message: 'Your registration details or rank were modified by an administrator.',
        type: 'INFO',
    });

    res.status(200).json({
        status: 'success',
        message: 'Profile updated successfully.',
        data: { user: updated },
    });
});

// PATCH /users/:id/force-password-reset — Admin: Force change a user's password
export const forceResetPassword = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { id } = req.params;
    const { newPassword, mustChange = true } = req.body;

    if (id === req.user.id) {
        return next(new AppError('Please use your own profile settings to change your password.', 400));
    }

    // Fetch the target user's role and churchId
    const { data: targetUser, error: fetchError } = await supabase
        .from('users')
        .select('id, role, churchId, raNumber, firstName, lastName')
        .eq('id', id)
        .single();

    if (fetchError || !targetUser) return next(new AppError('User not found', 404));

    if (!canManageUser(req.user, targetUser)) {
        return next(
            new AppError(
                `You do not have permission to reset the password for this ${targetUser.role.replace(/_/g, ' ')}.`,
                403,
            ),
        );
    }

    const problem = passwordProblem(targetUser.role, String(newPassword ?? ''), targetUser);
    if (problem) return next(new AppError(problem, 400));

    // Hash the new password
    const hashed = await bcrypt.hash(newPassword, 12);

    // Update password
    const { error: updateError } = await supabase
        .from('users')
        .update({
            password: hashed,
            passwordChangedAt: new Date().toISOString(),
            mustChangePassword: mustChange,
            failedLoginCount: 0,
            lockedUntil: null,
        })
        .eq('id', id);

    if (updateError) return next(new AppError(updateError.message, 500));
    await revokeAllSessions(id as string);

    logAudit({
        userId: req.user.id,
        action: 'FORCE_PASSWORD_RESET',
        resourceId: id as string,
        resource: 'USER',
        details: { targetRole: targetUser.role },
    });

    res.status(200).json({
        status: 'success',
        message: 'Password forcefully reset successfully.',
    });
});
