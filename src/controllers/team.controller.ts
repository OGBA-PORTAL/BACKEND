import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import {
    initialPaymentStatus,
    isPaid,
    paymentStatusAfter,
    registrationBlock,
    BLOCK_MESSAGES,
} from '../domain/programmes.js';
import { validateResponses } from '../domain/programmeForm.js';
import { isAssociationLevel } from '../domain/roles.js';
import { teamProblem } from '../domain/teams.js';
import { assertChurchScope, getProgramme, loadMembers, ProgrammeRow } from '../services/programmeAccess.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

interface TeamRow {
    id: string;
    programmeId: string;
    churchId: string;
    name: string;
    captainId: string | null;
    amountPaid: number;
    paymentNote: string | null;
    [key: string]: unknown;
}

const teamProgramme = async (id: string): Promise<ProgrammeRow> => {
    const p = await getProgramme(id);
    if (p.entryMode !== 'TEAM') throw new AppError('This event does not take team entries.', 400);
    return p;
};

const getTeam = async (req: Request, p: ProgrammeRow): Promise<TeamRow> => {
    const { data } = await supabase
        .from('programme_teams')
        .select('*')
        .eq('id', String(req.params.teamId))
        .eq('programmeId', p.id)
        .single();
    if (!data) throw new AppError('Team not found', 404);
    if (!isAssociationLevel(req.user.role) && data.churchId !== req.user.churchId) {
        throw new AppError('You can only manage teams of your own church.', 403);
    }
    return data as TeamRow;
};

/** Everyone on a team must be an active member of one church; a church admin's team is their own church. */
const checkMembers = async (req: Request, ids: string[]) => {
    const members = await loadMembers(ids);
    if (members.length !== ids.length) throw new AppError('Some members were not found.', 404);
    assertChurchScope(req, members);
    const inactive = members.find((m) => m.status !== 'ACTIVE');
    if (inactive) throw new AppError(`${inactive.firstName} ${inactive.lastName} is not an active member.`, 400);
    const churchId = members[0].churchId;
    if (!churchId || members.some((m) => m.churchId !== churchId)) {
        throw new AppError('A team must be made of members from one church.', 400);
    }
    return { members, churchId };
};

/** Members already in this event (on another team, or registered alone) cannot join a second time. */
const assertNotRegistered = async (programmeId: string, ids: string[], exceptTeamId?: string) => {
    const { data } = await supabase
        .from('programme_registrations')
        .select('userId, teamId')
        .eq('programmeId', programmeId)
        .in('userId', ids);
    const taken = (data ?? []).filter((r) => r.teamId !== exceptTeamId);
    if (taken.length > 0) {
        const [m] = await loadMembers([taken[0].userId]);
        throw new AppError(`${m.firstName} ${m.lastName} is already registered for this event.`, 409);
    }
};

export const createTeam = catchAsync(async (req: Request, res: Response) => {
    const p = await teamProgramme(String(req.params.id));
    if (req.user.role === 'RA') throw new AppError('Your church admin enters the team.', 403);

    const memberIds: string[] = req.body.memberIds;
    const problem = teamProblem({
        name: req.body.name,
        memberIds,
        captainId: req.body.captainId,
        min: p.teamMin,
        max: p.teamMax,
    });
    if (problem) throw new AppError(problem, 400);
    const checked = validateResponses(p.formFields ?? [], req.body.responses ?? {});
    if (!checked.ok) throw new AppError(Object.values(checked.errors)[0], 400);
    const { churchId } = await checkMembers(req, memberIds);

    const { data: existing } = await supabase.from('programme_teams').select('id, name').eq('programmeId', p.id);
    if ((existing ?? []).some((t) => t.name.trim().toLowerCase() === req.body.name.trim().toLowerCase())) {
        throw new AppError('A team with this name already exists.', 409);
    }
    const block = registrationBlock(p, (existing ?? []).length, new Date(), 1);
    if (block) throw new AppError(BLOCK_MESSAGES[block], block === 'FULL' ? 409 : 400);
    await assertNotRegistered(p.id, memberIds);

    const status = initialPaymentStatus(p);
    const { data: team, error } = await supabase
        .from('programme_teams')
        .insert({
            programmeId: p.id,
            churchId,
            name: req.body.name.trim(),
            captainId: req.body.captainId ?? null,
            responses: checked.clean,
            registeredBy: req.user.id,
            paymentStatus: status,
            amountPaid: 0,
            createdAt: new Date().toISOString(),
        })
        .select()
        .single();
    if (error || !team) throw new AppError('Could not enter the team. Please try again.', 500);
    const { error: regError } = await supabase.from('programme_registrations').insert(
        memberIds.map((userId) => ({
            programmeId: p.id,
            userId,
            teamId: team.id,
            registeredBy: req.user.id,
            paymentStatus: status,
            amountPaid: 0,
            responses: {},
        })),
    );
    if (regError) {
        await supabase.from('programme_teams').delete().eq('id', team.id);
        throw new AppError('Could not enter the team. Please try again.', 500);
    }
    await logAudit({
        userId: req.user.id,
        action: 'TEAM_CREATE',
        resource: 'programmes',
        resourceId: p.id,
        details: { teamId: team.id, size: memberIds.length },
        req,
    });
    res.status(201).json({ status: 'success', data: { team, feeDue: isPaid(p) ? p.fee : 0 } });
});

export const listTeams = catchAsync(async (req: Request, res: Response) => {
    const p = await teamProgramme(String(req.params.id));
    let tq = supabase
        .from('programme_teams')
        .select('*')
        .eq('programmeId', p.id)
        .order('createdAt', { ascending: true });
    if (!isAssociationLevel(req.user.role)) tq = tq.eq('churchId', req.user.churchId);
    const { data: teams } = await tq;
    const ids = (teams ?? []).map((t) => t.id);
    const { data: regs } = ids.length
        ? await supabase.from('programme_registrations').select('teamId, userId, checkedInAt').in('teamId', ids)
        : { data: [] };
    const users = await loadMembers([...new Set((regs ?? []).map((r) => r.userId))]);
    const { data: churches } = await supabase.from('churches').select('id, name');
    const list = (teams ?? []).map((t) => ({
        ...t,
        churchName: (churches ?? []).find((c) => c.id === t.churchId)?.name ?? '',
        members: (regs ?? [])
            .filter((r) => r.teamId === t.id)
            .map((r) => {
                const u = users.find((x) => x.id === r.userId);
                return {
                    id: r.userId,
                    name: u ? `${u.firstName} ${u.lastName}` : '',
                    raNumber: u?.raNumber ?? '',
                    checkedIn: !!r.checkedInAt,
                };
            }),
    }));
    res.json({ status: 'success', results: list.length, data: { teams: list } });
});

export const updateTeam = catchAsync(async (req: Request, res: Response) => {
    const p = await teamProgramme(String(req.params.id));
    const team = await getTeam(req, p);
    const { data: current } = await supabase
        .from('programme_registrations')
        .select('userId, checkedInAt')
        .eq('teamId', team.id);
    if ((current ?? []).some((r) => r.checkedInAt))
        throw new AppError('Someone on this team has already checked in, so it cannot be changed.', 409);

    const currentIds = (current ?? []).map((r) => r.userId);
    const memberIds: string[] = req.body.memberIds ?? currentIds;
    const name: string = (req.body.name ?? team.name).trim();
    const captainId = req.body.captainId !== undefined ? req.body.captainId : team.captainId;
    const problem = teamProblem({ name, memberIds, captainId, min: p.teamMin, max: p.teamMax });
    if (problem) throw new AppError(problem, 400);

    const patch: Record<string, unknown> = { name, captainId: captainId ?? null };
    if (req.body.responses !== undefined) {
        const checked = validateResponses(p.formFields ?? [], req.body.responses);
        if (!checked.ok) throw new AppError(Object.values(checked.errors)[0], 400);
        patch.responses = checked.clean;
    }
    if (name.toLowerCase() !== team.name.trim().toLowerCase()) {
        const { data: others } = await supabase.from('programme_teams').select('id, name').eq('programmeId', p.id);
        if ((others ?? []).some((t) => t.id !== team.id && t.name.trim().toLowerCase() === name.toLowerCase())) {
            throw new AppError('A team with this name already exists.', 409);
        }
    }
    const added = memberIds.filter((id) => !currentIds.includes(id));
    const removed = currentIds.filter((id) => !memberIds.includes(id));
    if (added.length > 0) {
        const { churchId } = await checkMembers(req, memberIds);
        if (churchId !== team.churchId) throw new AppError('A team must be made of members from one church.', 400);
        await assertNotRegistered(p.id, added, team.id);
    }
    const { error } = await supabase.from('programme_teams').update(patch).eq('id', team.id);
    if (error) throw new AppError('Could not update the team.', 500);
    if (removed.length > 0)
        await supabase.from('programme_registrations').delete().eq('teamId', team.id).in('userId', removed);
    if (added.length > 0) {
        await supabase.from('programme_registrations').insert(
            added.map((userId) => ({
                programmeId: p.id,
                userId,
                teamId: team.id,
                registeredBy: req.user.id,
                paymentStatus: (team as { paymentStatus?: string }).paymentStatus ?? initialPaymentStatus(p),
                amountPaid: 0,
                responses: {},
            })),
        );
    }
    await logAudit({
        userId: req.user.id,
        action: 'TEAM_UPDATE',
        resource: 'programmes',
        resourceId: p.id,
        details: { teamId: team.id, added: added.length, removed: removed.length },
        req,
    });
    res.json({ status: 'success', data: { updated: true } });
});

export const deleteTeam = catchAsync(async (req: Request, res: Response) => {
    const p = await teamProgramme(String(req.params.id));
    const team = await getTeam(req, p);
    const { data: current } = await supabase
        .from('programme_registrations')
        .select('checkedInAt')
        .eq('teamId', team.id);
    if (Number(team.amountPaid) > 0 || (current ?? []).some((r) => r.checkedInAt)) {
        throw new AppError('This team has a payment or attendance recorded and cannot be withdrawn.', 409);
    }
    await supabase.from('programme_registrations').delete().eq('teamId', team.id);
    await supabase.from('programme_teams').delete().eq('id', team.id);
    await logAudit({
        userId: req.user.id,
        action: 'TEAM_DELETE',
        resource: 'programmes',
        resourceId: p.id,
        details: { teamId: team.id },
        req,
    });
    res.json({ status: 'success', data: { deleted: true } });
});

/** Payment is for the whole team: the fee is per team, and every member's row follows the team's status. */
export const recordTeamPayment = catchAsync(async (req: Request, res: Response) => {
    const p = await teamProgramme(String(req.params.id));
    if (!isPaid(p)) throw new AppError('This programme is free.', 400);
    const team = await getTeam(req, p);
    const total = Number(team.amountPaid) + req.body.amount;
    const status = paymentStatusAfter(Number(p.fee), total);
    const paidAt = status === 'PAID' ? new Date().toISOString() : null;
    const { error } = await supabase
        .from('programme_teams')
        .update({
            amountPaid: total,
            paymentStatus: status,
            paidAt,
            paymentNote: req.body.note ?? team.paymentNote ?? null,
            paymentRecordedBy: req.user.id,
        })
        .eq('id', team.id);
    if (error) throw new AppError('Could not record the payment.', 500);
    await supabase.from('programme_registrations').update({ paymentStatus: status, paidAt }).eq('teamId', team.id);
    await logAudit({
        userId: req.user.id,
        action: 'RECORD_PAYMENT',
        resource: 'programmes',
        resourceId: p.id,
        details: { teamId: team.id, amount: req.body.amount, total, status },
        req,
    });
    res.json({ status: 'success', data: { paymentStatus: status, amountPaid: total } });
});
