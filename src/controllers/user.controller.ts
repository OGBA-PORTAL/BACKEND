import { registerMembers } from '../services/member.service.js';
import { memberStats } from '../services/memberStats.service.js';
import { buildSearchFilter } from '../utils/search.js';
import { logger } from '../lib/logger.js';
import { startSession } from '../services/token.service.js';
import { canAdministerUser, canAssignRole, canManageUser, rolesBelow } from '../domain/roles.js';
import { Request, Response, NextFunction } from 'express';
import { supabase } from '../config/supabase.js';
import { catchAsync } from '../utils/catchAsync.js';
import { AppError } from '../utils/AppError.js';
import bcrypt from 'bcrypt';
import { NotificationService } from '../services/notification.service.js';
import { logAudit } from '../utils/auditLogger.js';

/** Safety cap for callers that don't paginate yet. */
const MAX_UNPAGINATED_USERS = 5000;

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

// GET /users/me
export const getMe = (req: Request, res: Response) => {
    res.status(200).json({
        status: 'success',
        data: { user: req.user },
    });
};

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
    const token = startSession(res, req.user.id);
    res.status(200).json({ status: 'success', message: 'Password updated successfully', token });
});

// GET /users — Admin: list all users (Scoped by Role)
export const getAllUsers = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    // Optional server-side filtering + pagination. Without `page` the full (capped) list is returned, as before.
    const { page, pageSize = 50, search, churchId, role, status } = req.query as Record<string, string | undefined>;
    const paginate = page !== undefined;
    const pageNum = Number(page);
    const size = Number(pageSize);

    let query = supabase
        .from('users')
        .select(
            `
            id, raNumber, firstName, lastName, role, status, churchId, rankId, createdAt,
            churches (id, name, code),
            ranks (id, name, level)
        `,
            { count: 'exact' },
        )
        .order('createdAt', { ascending: false });

    const searchFilter = buildSearchFilter(search, ['firstName', 'lastName', 'raNumber']);
    if (searchFilter) query = query.or(searchFilter);
    if (churchId) query = query.eq('churchId', churchId);
    if (role) query = query.eq('role', role);
    if (status) query = query.eq('status', status);
    query = paginate ? query.range((pageNum - 1) * size, pageNum * size - 1) : query.limit(MAX_UNPAGINATED_USERS);

    // 1. Church Admin: Strict Local Scope
    if (req.user.role === 'CHURCH_ADMIN') {
        query = query.eq('churchId', req.user.churchId);
        // Optional: Hide anyone who isn't RA or CHURCH_ADMIN if they ever get added to this church
        query = query.in('role', ['RA', 'CHURCH_ADMIN']);
    }

    // 2. Association Officer: Zone Scope (exclude System Admins)
    if (req.user.role === 'ASSOCIATION_OFFICER') {
        // Can see Peers (Assoc), Church Admins, and RAs. Hides System Admin.
        query = query.neq('role', 'SYSTEM_ADMIN');
    }

    // 3. System Admin: Global Scope (Sees everyone)

    const { data: users, error, count } = await query;

    if (error) {
        logger.error({ err: error }, 'Error fetching users');
        return next(new AppError(error.message, 500));
    }

    res.status(200).json({
        status: 'success',
        results: users.length,
        ...(paginate && { meta: { total: count ?? users.length, page: pageNum, pageSize: size } }),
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

// PATCH /users/bulk-status — Admin: bulk update users status
// Accepts { status, churchId? } criteria — backend queries users directly to avoid large URL payloads
export const bulkUpdateStatus = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const { status, userIds } = req.body;
    let { churchId } = req.body;

    // Church admins are always confined to their own church (A1)
    if (req.user.role === 'CHURCH_ADMIN') {
        if (!req.user.churchId) return next(new AppError('You do not belong to a church.', 403));
        churchId = req.user.churchId;
    }

    // Determine which roles this admin can target
    const targetableRoles = rolesBelow(req.user.role);

    if (targetableRoles.length === 0) {
        return next(new AppError('You do not have permission to bulk-update any users.', 403));
    }

    // Build the query on the backend
    let query = supabase
        .from('users')
        .select('id, role, status')
        .in('role', targetableRoles)
        .neq('id', req.user.id)
        .neq('status', status) // Skip users already in the desired state
        .limit(10000);

    // If a churchId is provided, scope to that church only
    if (churchId) {
        query = query.eq('churchId', churchId);
    } else if (req.user.role === 'ASSOCIATION_OFFICER' && !userIds) {
        // Association officers cannot do global updates without a churchId
        return next(new AppError('Association officers must specify a church for bulk updates.', 403));
    }
    // Restrict to the chosen members (role/church scoping above still applies)
    if (userIds) query = query.in('id', userIds);

    const { data: targetUsers, error: fetchErr } = await query;

    if (fetchErr) {
        return next(new AppError(fetchErr.message, 500));
    }
    if (!targetUsers || targetUsers.length === 0) {
        return res.status(200).json({
            status: 'success',
            message: 'No users found to update (they may already be in the desired state).',
            data: { updatedCount: 0 },
        });
    }

    const safeUserIds = targetUsers.map((u) => u.id);

    // Chunk size to avoid "URL Too Long" in Supabase REST client
    // 50 UUIDs * 36 chars = ~1.8KB query string, well within limits
    const CHUNK_SIZE = 50;

    for (let i = 0; i < safeUserIds.length; i += CHUNK_SIZE) {
        const chunk = safeUserIds.slice(i, i + CHUNK_SIZE);

        // Execute the bulk update for this chunk
        const { error } = await supabase
            .from('users')
            .update({ status, status_updated_by: req.user.id })
            .in('id', chunk);

        if (error) {
            logger.error({ err: error, index: i }, 'bulkUpdateStatus chunk failed');
            return next(new AppError(error.message, 500));
        }
    }

    // Fire notifications asynchronously in chunks — do not block response
    const isSuspended = status === 'SUSPENDED';
    const notifyTitle = isSuspended ? 'Account Suspended' : 'Account Activated';
    const notifyMessage = isSuspended
        ? 'Your account has been suspended by an administrator.'
        : 'Your account is now active.';
    const notifyType = isSuspended ? 'ALERT' : 'SUCCESS';

    const notifyPromises = [];
    for (let i = 0; i < safeUserIds.length; i += CHUNK_SIZE) {
        const chunk = safeUserIds.slice(i, i + CHUNK_SIZE);
        notifyPromises.push(
            NotificationService.notifyUsers(chunk, notifyTitle, notifyMessage, notifyType).catch((err) =>
                logger.error({ err }, 'Bulk notification chunk error'),
            ),
        );
    }
    // Let notifications flush in the background
    Promise.all(notifyPromises);

    res.status(200).json({
        status: 'success',
        message: `Successfully ${isSuspended ? 'suspended' : 'activated'} ${safeUserIds.length} users.`,
        data: { updatedCount: safeUserIds.length },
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

    if (!newPassword || newPassword.length < 6) {
        return next(new AppError('Please provide a new password with at least 6 characters.', 400));
    }

    if (id === req.user.id) {
        return next(new AppError('Please use your own profile settings to change your password.', 400));
    }

    // Fetch the target user's role and churchId
    const { data: targetUser, error: fetchError } = await supabase
        .from('users')
        .select('id, role, churchId')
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

    // Hash the new password
    const hashed = await bcrypt.hash(newPassword, 12);

    // Update password
    const { error: updateError } = await supabase
        .from('users')
        .update({ password: hashed, passwordChangedAt: new Date().toISOString(), mustChangePassword: mustChange })
        .eq('id', id);

    if (updateError) return next(new AppError(updateError.message, 500));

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
