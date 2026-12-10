import { supabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';

const PAGE = 1000; // Supabase returns at most 1000 rows per request

interface Slim {
    churchId: string | null;
    role: string;
    status: string;
}

export interface ChurchCounts {
    churchId: string | null;
    total: number;
    ra: number;
    churchAdmins: number;
    active: number;
    suspended: number;
    pending: number;
    /** RA members only: what the bulk activate/suspend actions act on. */
    raActive: number;
    raSuspended: number;
}
export interface MemberStats {
    total: number;
    byRole: Record<string, number>;
    byStatus: Record<string, number>;
    byChurch: ChurchCounts[];
}

/** Pure: tally slim user rows. */
export function tally(rows: Slim[]): MemberStats {
    const byRole: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    const churches = new Map<string | null, ChurchCounts>();
    for (const r of rows) {
        byRole[r.role] = (byRole[r.role] ?? 0) + 1;
        byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
        let c = churches.get(r.churchId);
        if (!c) {
            c = {
                churchId: r.churchId,
                total: 0,
                ra: 0,
                churchAdmins: 0,
                active: 0,
                suspended: 0,
                pending: 0,
                raActive: 0,
                raSuspended: 0,
            };
            churches.set(r.churchId, c);
        }
        c.total += 1;
        if (r.role === 'RA') c.ra += 1;
        if (r.role === 'CHURCH_ADMIN') c.churchAdmins += 1;
        if (r.status === 'ACTIVE') c.active += 1;
        if (r.status === 'SUSPENDED') c.suspended += 1;
        if (r.status === 'PENDING_ACTIVATION') c.pending += 1;
        if (r.role === 'RA' && r.status === 'ACTIVE') c.raActive += 1;
        if (r.role === 'RA' && r.status === 'SUSPENDED') c.raSuspended += 1;
    }
    return { total: rows.length, byRole, byStatus, byChurch: [...churches.values()] };
}

/**
 * Counts for the caller's scope, reading only three small columns, page by page, so it stays correct past
 * the 1000-row response limit.
 */
export async function memberStats(scope: { churchId?: string; excludeRole?: string }): Promise<MemberStats> {
    const rows: Slim[] = [];
    for (let from = 0; ; from += PAGE) {
        let q = supabase
            .from('users')
            .select('churchId, role, status')
            .order('id', { ascending: true })
            .range(from, from + PAGE - 1);
        if (scope.churchId) q = q.eq('churchId', scope.churchId);
        if (scope.excludeRole) q = q.neq('role', scope.excludeRole);
        const { data, error } = await q;
        if (error) throw new AppError('Could not load the member counts.', 500);
        rows.push(...((data ?? []) as Slim[]));
        if ((data ?? []).length < PAGE) break;
    }
    return tally(rows);
}
