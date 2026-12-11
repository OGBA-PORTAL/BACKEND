import bcrypt from 'bcrypt';
import { Request } from 'express';
import { supabase } from '../config/supabase.js';
import { generateTempPassword } from '../domain/passwords.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { orgMoney } from './orgExam.service.js';

const BCRYPT_COST = 12;

export interface OrganisationRow {
    id: string;
    name: string;
    code: string;
    status: 'ACTIVE' | 'SUSPENDED';
    feePerHead: number;
    [key: string]: unknown;
}

const audit = (req: Request, action: string, id: string, details: object) =>
    logAudit({ userId: req.user.id, action, resource: 'organisations', resourceId: id, details, req });

export async function listOrganisations() {
    const { data: orgs } = await supabase.from('organisations').select('*').order('name', { ascending: true });
    const { data: members } = await supabase.from('organisation_members').select('organisationId, memberRole');
    const { data: exams } = await supabase.from('exams').select('organisationId');
    const money = await Promise.all(((orgs ?? []) as OrganisationRow[]).map((o) => orgMoney(o.id)));
    return ((orgs ?? []) as OrganisationRow[]).map((o, i) => ({
        ...o,
        money: money[i],
        feePerHead: Number(o.feePerHead),
        admins: (members ?? []).filter((m) => m.organisationId === o.id && m.memberRole === 'ADMIN').length,
        participants: (members ?? []).filter((m) => m.organisationId === o.id && m.memberRole === 'PARTICIPANT').length,
        exams: (exams ?? []).filter((e) => e.organisationId === o.id).length,
    }));
}

/**
 * Deletes an organisation that has never handled money or results: its exams (and their questions), its sign-up
 * links, and the accounts that belonged only to it. Anything with payments or sittings is kept (suspend it instead),
 * because those records are the organisation's and the candidates' history.
 */
export async function deleteOrganisation(req: Request, id: string) {
    const { data: org } = await supabase.from('organisations').select('id, name, code').eq('id', id).maybeSingle();
    if (!org) throw new AppError('Organisation not found', 404);

    const { data: examRows } = await supabase.from('exams').select('id').eq('organisationId', id);
    const examIds = (examRows ?? []).map((e) => e.id as string);
    const [{ data: ledger }, { data: paid }, { data: attempts }, { data: open }] = await Promise.all([
        supabase.from('org_ledger').select('id').eq('organisationId', id).limit(1),
        supabase
            .from('online_payments')
            .select('id')
            .eq('organisationId', id)
            .in('status', ['PAID', 'REVIEW'])
            .limit(1),
        examIds.length
            ? supabase.from('exam_attempts').select('id').in('examId', examIds).limit(1)
            : Promise.resolve({ data: [] as { id: string }[] }),
        supabase.from('online_payments').select('id, createdAt').eq('organisationId', id).eq('status', 'PENDING'),
    ]);
    if ((ledger ?? []).length || (paid ?? []).length)
        throw new AppError(
            `${org.name} has payments on record, so it cannot be deleted. Suspend it instead to stop new activity.`,
            409,
        );
    if ((attempts ?? []).length)
        throw new AppError(
            `Candidates have already sat ${org.name}'s exams, so it cannot be deleted without erasing their results. Suspend it instead.`,
            409,
        );
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    if ((open ?? []).some((p) => new Date(String(p.createdAt)).getTime() > dayAgo))
        throw new AppError('A payment for this organisation is in progress. Try again in a day.', 409);

    // Accounts that belong to no other organisation go with it
    const { data: members } = await supabase.from('organisation_members').select('userId').eq('organisationId', id);
    const memberIds = (members ?? []).map((m) => m.userId as string);
    const { data: others } = memberIds.length
        ? await supabase
              .from('organisation_members')
              .select('userId, organisationId')
              .in('userId', memberIds)
              .neq('organisationId', id)
        : { data: [] as { userId: string }[] };
    const shared = new Set((others ?? []).map((o) => o.userId));
    const { data: accounts } = memberIds.length
        ? await supabase.from('users').select('id, role').in('id', memberIds)
        : { data: [] as { id: string; role: string }[] };
    const accountIds = (accounts ?? [])
        .filter((u) => (u.role === 'EXTERNAL' || u.role === 'ORG_ADMIN') && !shared.has(u.id))
        .map((u) => u.id);

    if (examIds.length) {
        await supabase.from('questions').delete().in('examId', examIds);
        await supabase.from('exam_entries').delete().in('examId', examIds);
        const { error } = await supabase.from('exams').delete().in('id', examIds);
        if (error) throw new AppError('Could not remove the organisation’s exams.', 500);
    }
    await supabase.from('online_payments').delete().eq('organisationId', id).in('status', ['PENDING', 'EXPIRED']);
    let accountsRemoved = 0;
    for (const uid of accountIds) {
        const { error } = await supabase.from('users').delete().eq('id', uid);
        if (!error) accountsRemoved += 1; // an account that cannot be removed is left, with no access to anything
    }
    const { error: delError } = await supabase.from('organisations').delete().eq('id', id);
    if (delError) throw new AppError('Could not delete the organisation.', 500);
    await audit(req, 'ORG_DELETE', id, { name: org.name, code: org.code, exams: examIds.length, accountsRemoved });
    return { name: org.name, exams: examIds.length, accountsRemoved };
}

export async function createOrganisation(req: Request, input: { name: string; code: string; feePerHead: number }) {
    const { data: clash } = await supabase.from('organisations').select('id').eq('code', input.code).maybeSingle();
    if (clash) throw new AppError(`The code ${input.code} is already used by another organisation.`, 409);
    const { data, error } = await supabase
        .from('organisations')
        .insert({ name: input.name, code: input.code, feePerHead: input.feePerHead, createdBy: req.user.id })
        .select()
        .single();
    if (error || !data) throw new AppError('Could not create the organisation.', 500);
    await audit(req, 'ORG_CREATE', data.id, input);
    return data as OrganisationRow;
}

export async function updateOrganisation(req: Request, id: string, patch: Record<string, unknown>) {
    const { data: org } = await supabase.from('organisations').select('*').eq('id', id).maybeSingle();
    if (!org) throw new AppError('Organisation not found', 404);
    const { data, error } = await supabase.from('organisations').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AppError('Could not update the organisation.', 500);
    await audit(req, 'ORG_UPDATE', id, patch);
    return data as OrganisationRow;
}

/** Creates the organisation's admin account. The login id and temporary password are shown once, to whoever creates it. */
export async function createOrgAdmin(req: Request, orgId: string, input: { firstName: string; lastName: string }) {
    const { data: org } = await supabase.from('organisations').select('id, code').eq('id', orgId).maybeSingle();
    if (!org) throw new AppError('Organisation not found', 404);
    const { data: raNumber, error: numErr } = await supabase.rpc('next_org_number', { p_org: orgId });
    if (numErr || typeof raNumber !== 'string')
        throw new AppError('Could not allocate a login number. Please try again.', 503);
    const tempPassword = generateTempPassword(10);
    const { data: user, error } = await supabase
        .from('users')
        .insert({
            raNumber,
            password: await bcrypt.hash(tempPassword, BCRYPT_COST),
            firstName: input.firstName.trim(),
            lastName: input.lastName.trim(),
            role: 'ORG_ADMIN',
            status: 'ACTIVE',
            churchId: null,
            rankId: null,
            mustChangePassword: true,
        })
        .select('id')
        .single();
    if (error || !user) throw new AppError('Could not create the admin account.', 500);
    const { error: memberErr } = await supabase
        .from('organisation_members')
        .insert({ organisationId: orgId, userId: user.id, memberRole: 'ADMIN' });
    if (memberErr) throw new AppError('Could not link the admin to the organisation.', 500);
    await audit(req, 'ORG_ADMIN_CREATE', orgId, { userId: user.id, raNumber });
    return { raNumber, tempPassword };
}
