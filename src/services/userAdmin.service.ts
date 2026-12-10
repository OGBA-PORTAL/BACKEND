import { supabase } from '../config/supabase.js';
import { rolesBelow } from '../domain/roles.js';
import { logger } from '../lib/logger.js';
import type { AuthUser } from '../types/auth.js';
import { AppError } from '../utils/AppError.js';
import { buildSearchFilter } from '../utils/search.js';
import { NotificationService } from './notification.service.js';

/** Safety cap for callers that don't paginate (Supabase itself returns at most 1000 rows per request). */
const MAX_UNPAGINATED_USERS = 5000;
const CHUNK_SIZE = 50; // keeps ".in(ids)" URLs short

export interface UserListQuery {
    page?: string;
    pageSize?: string;
    search?: string;
    churchId?: string;
    role?: string;
    status?: string;
}

/**
 * Users the caller may see, filtered and (optionally) paged.
 * Church admin: own church only. Association officer: everyone except system admins. System admin: everyone.
 */
export async function listUsers(caller: AuthUser, q: UserListQuery) {
    const paginate = q.page !== undefined;
    const page = Number(q.page);
    const size = Number(q.pageSize ?? 50);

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

    const searchFilter = buildSearchFilter(q.search, ['firstName', 'lastName', 'raNumber']);
    if (searchFilter) query = query.or(searchFilter);
    if (q.churchId) query = query.eq('churchId', q.churchId);
    if (q.role) query = query.eq('role', q.role);
    if (q.status) query = query.eq('status', q.status);
    query = paginate ? query.range((page - 1) * size, page * size - 1) : query.limit(MAX_UNPAGINATED_USERS);

    if (caller.role === 'CHURCH_ADMIN') {
        query = query.eq('churchId', caller.churchId).in('role', ['RA', 'CHURCH_ADMIN']);
    } else if (caller.role === 'ASSOCIATION_OFFICER') {
        query = query.neq('role', 'SYSTEM_ADMIN');
    }

    const { data: users, error, count } = await query;
    if (error) {
        logger.error({ err: error }, 'Error fetching users');
        throw new AppError(error.message, 500);
    }
    return { users: users ?? [], total: count ?? (users ?? []).length, paginate, page, size };
}

/**
 * Activate or suspend many users at once. The caller is confined to the roles below theirs, and a church admin
 * to their own church. Members already in the target state are skipped. Returns how many changed.
 */
export async function bulkSetStatus(
    caller: AuthUser,
    input: { status: 'ACTIVE' | 'SUSPENDED'; churchId?: string; userIds?: string[] },
): Promise<number> {
    const { status, userIds } = input;
    let churchId = input.churchId;

    if (caller.role === 'CHURCH_ADMIN') {
        if (!caller.churchId) throw new AppError('You do not belong to a church.', 403);
        churchId = caller.churchId; // always their own church (A1)
    }
    const targetableRoles = rolesBelow(caller.role);
    if (targetableRoles.length === 0) throw new AppError('You do not have permission to bulk-update any users.', 403);

    let query = supabase
        .from('users')
        .select('id, role, status')
        .in('role', targetableRoles)
        .neq('id', caller.id)
        .neq('status', status)
        .limit(10000);
    if (churchId) {
        query = query.eq('churchId', churchId);
    } else if (caller.role === 'ASSOCIATION_OFFICER' && !userIds) {
        throw new AppError('Association officers must specify a church for bulk updates.', 403);
    }
    if (userIds) query = query.in('id', userIds);

    const { data: targets, error: fetchErr } = await query;
    if (fetchErr) throw new AppError(fetchErr.message, 500);
    const ids = (targets ?? []).map((u) => u.id);
    if (ids.length === 0) return 0;

    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const { error } = await supabase
            .from('users')
            .update({ status, status_updated_by: caller.id })
            .in('id', ids.slice(i, i + CHUNK_SIZE));
        if (error) {
            logger.error({ err: error, index: i }, 'bulkSetStatus chunk failed');
            throw new AppError(error.message, 500);
        }
    }

    // Tell the members, in the background: a slow notification must not hold up the response
    const suspended = status === 'SUSPENDED';
    const title = suspended ? 'Account Suspended' : 'Account Activated';
    const message = suspended ? 'Your account has been suspended by an administrator.' : 'Your account is now active.';
    const type = suspended ? 'ALERT' : 'SUCCESS';
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        NotificationService.notifyUsers(ids.slice(i, i + CHUNK_SIZE), title, message, type).catch((err) =>
            logger.error({ err }, 'Bulk notification chunk error'),
        );
    }
    return ids.length;
}
