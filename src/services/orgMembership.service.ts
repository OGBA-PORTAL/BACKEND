import { supabase } from '../config/supabase.js';

export interface Memberships {
    admin: string[];
    member: string[];
}

/** The ACTIVE organisations a user belongs to. A suspended organisation counts as no membership at all. */
export async function membershipsOf(userId: string): Promise<Memberships> {
    const { data } = await supabase
        .from('organisation_members')
        .select('organisationId, memberRole')
        .eq('userId', userId);
    const rows = (data ?? []) as { organisationId: string; memberRole: 'ADMIN' | 'PARTICIPANT' }[];
    if (rows.length === 0) return { admin: [], member: [] };
    const { data: orgs } = await supabase
        .from('organisations')
        .select('id')
        .in(
            'id',
            rows.map((r) => r.organisationId),
        )
        .eq('status', 'ACTIVE');
    const active = new Set((orgs ?? []).map((o: { id: string }) => o.id));
    const live = rows.filter((r) => active.has(r.organisationId));
    return {
        admin: live.filter((r) => r.memberRole === 'ADMIN').map((r) => r.organisationId),
        member: live.map((r) => r.organisationId),
    };
}
