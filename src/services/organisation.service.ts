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
