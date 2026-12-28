import { randomBytes } from 'crypto';
import bcrypt from 'bcrypt';
import { supabase } from '../config/supabase.js';
import { generateTempPassword, passwordProblem } from '../domain/passwords.js';
import { AppError } from '../utils/AppError.js';

const newToken = () => randomBytes(24).toString('base64url');
const BCRYPT_COST = 12;

export async function getActiveInvite(orgId: string) {
    const { data } = await supabase
        .from('org_invites')
        .select('token, createdAt')
        .eq('organisationId', orgId)
        .is('revokedAt', null)
        .maybeSingle();
    return data as { token: string; createdAt: string } | null;
}

export async function revokeInvite(orgId: string) {
    await supabase
        .from('org_invites')
        .update({ revokedAt: new Date().toISOString() })
        .eq('organisationId', orgId)
        .is('revokedAt', null);
}

/** Creates the organisation's sign-up link; any previous link stops working. */
export async function rotateInvite(orgId: string, userId: string) {
    await revokeInvite(orgId);
    const token = newToken();
    const { error } = await supabase.from('org_invites').insert({ organisationId: orgId, token, createdBy: userId });
    if (error) throw new AppError('Could not create the invite link.', 500);
    return token;
}

/** The organisation behind a live link, or 404 (revoked, unknown and suspended look the same). */
export async function resolveInvite(token: string) {
    const { data } = await supabase
        .from('org_invites')
        .select('organisationId')
        .eq('token', token)
        .is('revokedAt', null)
        .maybeSingle();
    const { data: org } = data
        ? await supabase.from('organisations').select('id, name, status').eq('id', data.organisationId).maybeSingle()
        : { data: null };
    if (!org || org.status !== 'ACTIVE')
        throw new AppError('This invite link is no longer valid. Ask the organiser for a new one.', 404);
    return { organisationId: org.id as string, organisationName: org.name as string };
}

/** An outside candidate signs up from the link: an active account, a login number, and membership of the organisation. */
export async function registerOutsider(
    token: string,
    input: { firstName: string; lastName: string; password: string; rankId?: string | null },
) {
    const { organisationId } = await resolveInvite(token);
    const weak = passwordProblem('EXTERNAL', input.password, input);
    if (weak) throw new AppError(weak, 400);
    if (input.rankId) {
        const { data: rank } = await supabase.from('ranks').select('id').eq('id', input.rankId).maybeSingle();
        if (!rank) throw new AppError('Choose your current rank from the list.', 400);
    }
    const { data: raNumber, error: numErr } = await supabase.rpc('next_org_number', { p_org: organisationId });
    if (numErr || typeof raNumber !== 'string')
        throw new AppError('Could not complete sign-up. Please try again.', 503);
    const { data: user, error } = await supabase
        .from('users')
        .insert({
            raNumber,
            password: await bcrypt.hash(input.password, BCRYPT_COST),
            firstName: input.firstName.trim(),
            lastName: input.lastName.trim(),
            role: 'EXTERNAL',
            status: 'ACTIVE',
            churchId: null,
            rankId: input.rankId ?? null,
        })
        .select('id')
        .single();
    if (error || !user) throw new AppError('Could not complete sign-up. Please try again.', 500);
    const { error: memberErr } = await supabase
        .from('organisation_members')
        .insert({ organisationId, userId: user.id, memberRole: 'PARTICIPANT' });
    if (memberErr) throw new AppError('Could not complete sign-up. Please try again.', 500);
    return raNumber;
}

/** A signed-in person (an RA, or a candidate of another organisation) joins this organisation. Safe to repeat. */
export async function joinAsMember(token: string, userId: string) {
    const { organisationId, organisationName } = await resolveInvite(token);
    const { data: existing } = await supabase
        .from('organisation_members')
        .select('id')
        .eq('organisationId', organisationId)
        .eq('userId', userId)
        .maybeSingle();
    if (!existing) {
        const { error } = await supabase
            .from('organisation_members')
            .insert({ organisationId, userId, memberRole: 'PARTICIPANT' });
        if (error) throw new AppError('Could not join. Please try again.', 500);
    }
    return { organisationId, organisationName };
}

export interface Participant {
    userId: string;
    firstName: string;
    lastName: string;
    raNumber: string;
    memberRole: 'ADMIN' | 'PARTICIPANT';
    kind: 'OUTSIDER' | 'MEMBER';
    joinedAt: string;
    status: string;
    rankId: string | null;
    rankName: string | null;
}

export async function listParticipants(orgId: string): Promise<Participant[]> {
    const { data: members } = await supabase
        .from('organisation_members')
        .select('userId, memberRole, createdAt')
        .eq('organisationId', orgId)
        .order('createdAt', { ascending: false });
    const rows = (members ?? []) as { userId: string; memberRole: 'ADMIN' | 'PARTICIPANT'; createdAt: string }[];
    if (rows.length === 0) return [];
    const { data: users } = await supabase
        .from('users')
        .select('id, firstName, lastName, raNumber, role, status, rankId')
        .in(
            'id',
            rows.map((r) => r.userId),
        );
    const byId = new Map((users ?? []).map((u) => [u.id as string, u]));
    const { data: ranks } = await supabase.from('ranks').select('id, name');
    const rankName = new Map((ranks ?? []).map((r) => [r.id as string, r.name as string]));
    return rows.flatMap((r) => {
        const u = byId.get(r.userId);
        if (!u) return [];
        return [
            {
                userId: r.userId,
                firstName: u.firstName,
                lastName: u.lastName,
                raNumber: u.raNumber,
                memberRole: r.memberRole,
                kind: u.role === 'EXTERNAL' || u.role === 'ORG_ADMIN' ? ('OUTSIDER' as const) : ('MEMBER' as const),
                joinedAt: r.createdAt,
                status: u.status,
                rankId: u.rankId ?? null,
                rankName: u.rankId ? (rankName.get(u.rankId) ?? null) : null,
            },
        ];
    });
}

/** Resets an outside candidate's password to a fresh temporary one, shown once. Association members reset their own. */
export async function resetOutsiderPassword(orgId: string, userId: string) {
    const { data: link } = await supabase
        .from('organisation_members')
        .select('memberRole')
        .eq('organisationId', orgId)
        .eq('userId', userId)
        .maybeSingle();
    const { data: user } = link
        ? await supabase.from('users').select('id, role').eq('id', userId).maybeSingle()
        : { data: null };
    if (!user) throw new AppError('Participant not found', 404);
    if (user.role !== 'EXTERNAL' || link?.memberRole !== 'PARTICIPANT')
        throw new AppError('Only outside candidates can be reset here.', 403);
    const tempPassword = generateTempPassword(10);
    const { error } = await supabase
        .from('users')
        .update({
            password: await bcrypt.hash(tempPassword, BCRYPT_COST),
            mustChangePassword: true,
            passwordChangedAt: new Date().toISOString(),
            failedLoginCount: 0,
            lockedUntil: null,
        })
        .eq('id', userId);
    if (error) throw new AppError('Could not reset the password.', 500);
    return tempPassword;
}

/** What happened to the account when someone was taken out. */
export type RemovalOutcome = 'ERASED' | 'LOCKED' | 'REMOVED';

/**
 * Takes someone out of the organisation. An outside account that belongs nowhere else is wiped (login, results,
 * entries) as if it never existed. If it has paid money we must keep that record, so the account is locked instead:
 * the login stops working. Association members only lose access to the organisation; their own account is untouched.
 * `admin` selects the admin path (system admin only) instead of the candidate path.
 */
export async function removeParticipant(orgId: string, userId: string, opts: { admin?: boolean } = {}) {
    const { data: link } = await supabase
        .from('organisation_members')
        .select('id, memberRole')
        .eq('organisationId', orgId)
        .eq('userId', userId)
        .maybeSingle();
    if (!link) throw new AppError(opts.admin ? 'Admin not found' : 'Participant not found', 404);
    if (opts.admin && link.memberRole !== 'ADMIN') throw new AppError('That person is not an admin here.', 400);
    if (!opts.admin && link.memberRole === 'ADMIN') throw new AppError('Admins are managed by the association.', 403);

    const { data: user } = await supabase.from('users').select('id, role').eq('id', userId).maybeSingle();
    await supabase.from('organisation_members').delete().eq('id', link.id);
    if (!user || (user.role !== 'EXTERNAL' && user.role !== 'ORG_ADMIN')) return 'REMOVED' as RemovalOutcome;

    const { data: others } = await supabase.from('organisation_members').select('id').eq('userId', userId).limit(1);
    if ((others ?? []).length > 0) return 'REMOVED' as RemovalOutcome; // still belongs to another organisation

    const { data: paid } = await supabase
        .from('online_payments')
        .select('id')
        .eq('payerId', userId)
        .in('status', ['PAID', 'REVIEW'])
        .limit(1);
    if ((paid ?? []).length > 0) {
        // the money record has to stay; the account just cannot be used any more
        await supabase.from('users').update({ status: 'SUSPENDED' }).eq('id', userId);
        return 'LOCKED' as RemovalOutcome;
    }
    await supabase.from('online_payments').delete().eq('payerId', userId); // unpaid checkouts only
    const { error } = await supabase.from('users').delete().eq('id', userId);
    if (error) {
        await supabase.from('users').update({ status: 'SUSPENDED' }).eq('id', userId);
        return 'LOCKED' as RemovalOutcome;
    }
    return 'ERASED' as RemovalOutcome;
}

/** An organisation admin (or the system admin) corrects an outside candidate's current rank. */
export async function setParticipantRank(orgId: string, userId: string, rankId: string | null) {
    const { data: link } = await supabase
        .from('organisation_members')
        .select('memberRole')
        .eq('organisationId', orgId)
        .eq('userId', userId)
        .maybeSingle();
    const { data: user } = link
        ? await supabase.from('users').select('id, role').eq('id', userId).maybeSingle()
        : { data: null };
    if (!user) throw new AppError('Participant not found', 404);
    if (user.role !== 'EXTERNAL' || link?.memberRole !== 'PARTICIPANT')
        throw new AppError('Only outside candidates can be changed here. Members keep their association rank.', 403);
    if (rankId) {
        const { data: rank } = await supabase.from('ranks').select('id').eq('id', rankId).maybeSingle();
        if (!rank) throw new AppError('That rank does not exist.', 400);
    }
    const { error } = await supabase.from('users').update({ rankId }).eq('id', userId);
    if (error) throw new AppError('Could not change the rank.', 500);
}

/** The organisations an admin runs, for the portal header and links. */
export async function myOrganisations(ids: string[]) {
    if (ids.length === 0) return [];
    const { data } = await supabase.from('organisations').select('id, name, code').in('id', ids);
    return (data ?? []) as { id: string; name: string; code: string }[];
}
