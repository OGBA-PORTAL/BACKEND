import { Request } from 'express';
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';
import { duesBlockExam, duesNeededForExams } from '../domain/dues.js';
import { DEFAULT_RATES, FeeRate, feeUsable, nextExamLevel, rateFor } from '../domain/examFees.js';
import { amountOwed, Instalment, instalmentAmount, isPartPaid } from '../domain/onlinePayment.js';
import { isAssociationLevel } from '../domain/roles.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { buildSearchFilter } from '../utils/search.js';
import { beginCheckout } from './onlinePayment.service.js';
import type { AuthUser } from '../types/auth.js';

const PAGE = 1000; // Supabase returns at most 1000 rows per request
const money = (n: number) => `₦${Number(n).toLocaleString('en-NG')}`;

interface MemberRow {
    id: string;
    firstName: string;
    lastName: string;
    raNumber: string;
    churchId: string | null;
    role: string;
    status: string;
    ranks: { name: string; level: number } | { name: string; level: number }[] | null;
}
interface FeeRow {
    id: string;
    userId: string;
    churchId: string | null;
    rankLevel: number;
    category: string;
    amount: number;
    amountPaid: number;
    status: 'PENDING' | 'PAID';
    attemptId: string | null;
    allowedAt?: string | null;
    [key: string]: unknown;
}

const rankOf = (m: MemberRow) => (Array.isArray(m.ranks) ? (m.ranks[0] ?? null) : m.ranks);

export async function loadRates(): Promise<(FeeRate & { id?: string })[]> {
    const { data } = await supabase.from('exam_fee_rates').select('*').order('minLevel', { ascending: true });
    const rows = (data ?? []) as (FeeRate & { id: string })[];
    return rows.length > 0 ? rows.map((r) => ({ ...r, amount: Number(r.amount) })) : DEFAULT_RATES;
}

async function topRankLevel(): Promise<number> {
    const { data } = await supabase.from('ranks').select('level').order('level', { ascending: false }).limit(1);
    return (data ?? [])[0]?.level ?? 0;
}

/** Which church's members the caller is looking at. A church admin: their own. Association: the one chosen. */
function scopeChurch(user: AuthUser, churchId?: string): string {
    if (isAssociationLevel(user.role)) {
        if (!churchId) throw new AppError('Choose a church first.', 400);
        return churchId;
    }
    if (user.role !== 'CHURCH_ADMIN' || !user.churchId) throw new AppError('Only a church admin can see this.', 403);
    return user.churchId;
}

async function loadMembers(ids: string[]): Promise<MemberRow[]> {
    const out: MemberRow[] = [];
    for (let i = 0; i < ids.length; i += 100) {
        const { data } = await supabase
            .from('users')
            .select('id, firstName, lastName, raNumber, churchId, role, status, ranks(name, level)')
            .in('id', ids.slice(i, i + 100));
        out.push(...((data ?? []) as MemberRow[]));
    }
    return out;
}

/** Everyone in the list must be an active member the caller may pay for. */
function assertPayable(user: AuthUser, members: MemberRow[], ids: string[]) {
    if (members.length !== new Set(ids).size) throw new AppError('Some members were not found.', 404);
    for (const m of members) {
        if (user.role === 'RA' || user.role === 'CHURCH_ADMIN') {
            const own = m.id === user.id;
            const mine = user.role === 'CHURCH_ADMIN' && m.churchId === user.churchId;
            if (!own && !mine) throw new AppError('You can only pay for members of your own church.', 403);
        }
        if (m.role !== 'RA' && m.role !== 'CHURCH_ADMIN') throw new AppError('Exam fees are for members only.', 400);
        if (m.status !== 'ACTIVE') {
            throw new AppError(`${m.firstName} ${m.lastName} is not an active member.`, 400);
        }
    }
}

async function openFees(userIds: string[]): Promise<FeeRow[]> {
    const out: FeeRow[] = [];
    for (let i = 0; i < userIds.length; i += 100) {
        const { data } = await supabase
            .from('exam_fees')
            .select('*')
            .in('userId', userIds.slice(i, i + 100))
            .is('attemptId', null);
        out.push(...((data ?? []) as FeeRow[]));
    }
    return out;
}

/**
 * Makes sure each member has an open voucher for their next exam at today's price. A paid voucher is never touched;
 * an unpaid one follows the current rate. Members past the last rank, or with no rate, are skipped.
 */
export async function ensureFees(members: MemberRow[]): Promise<FeeRow[]> {
    const [rates, top, open] = await Promise.all([loadRates(), topRankLevel(), openFees(members.map((m) => m.id))]);
    const have = new Map(open.map((f) => [f.userId, f]));
    const result: FeeRow[] = [];
    for (const m of members) {
        const level = nextExamLevel(rankOf(m)?.level ?? null, top);
        const rate = level ? rateFor(level, rates) : null;
        if (!level || !rate) continue;
        const existing = have.get(m.id);
        if (existing && existing.rankLevel === level) {
            if (
                existing.status === 'PENDING' &&
                Number(existing.amountPaid) === 0 &&
                Number(existing.amount) !== rate.amount
            ) {
                await supabase
                    .from('exam_fees')
                    .update({ amount: rate.amount, category: rate.category })
                    .eq('id', existing.id);
                result.push({ ...existing, amount: rate.amount, category: rate.category });
            } else result.push(existing);
            continue;
        }
        if (existing && existing.status === 'PENDING' && Number(existing.amountPaid) === 0) {
            // they were promoted since: the open voucher was for an older rank
            await supabase.from('exam_fees').delete().eq('id', existing.id).eq('status', 'PENDING');
        }
        const { data: created } = await supabase
            .from('exam_fees')
            .insert({
                userId: m.id,
                churchId: m.churchId,
                rankLevel: level,
                category: rate.category,
                amount: rate.amount,
                amountPaid: 0,
                status: 'PENDING',
                createdAt: new Date().toISOString(),
            })
            .select()
            .single();
        if (created) result.push(created as FeeRow);
    }
    return result;
}

function describeFee(m: MemberRow, f: FeeRow | undefined, rates: FeeRate[], top: number) {
    const level = nextExamLevel(rankOf(m)?.level ?? null, top);
    const rate = level ? rateFor(level, rates) : null;
    const mine = !!f && f.rankLevel === level ? f : undefined;
    const paid = mine?.status === 'PAID';
    const paidSoFar = mine ? Number(mine.amountPaid) : 0;
    const part = !!mine && !paid && isPartPaid(Number(mine.amount), paidSoFar);
    return {
        id: m.id,
        firstName: m.firstName,
        lastName: m.lastName,
        raNumber: m.raNumber,
        rank: rankOf(m)?.name ?? null,
        nextLevel: level,
        category: rate?.category ?? null,
        amount: rate?.amount ?? 0,
        amountPaid: paidSoFar,
        allowed: !!mine?.allowedAt,
        status: !level ? 'NO_EXAM' : !rate ? 'FREE' : paid ? 'PAID' : part ? 'PART' : 'UNPAID',
    } as const;
}

/** Exam fee status for a handful of members (the church members list shows it as a tag). Church-scoped. */
export async function feeStatuses(user: AuthUser, ids: string[]) {
    const [rates, top, members, fees] = await Promise.all([
        loadRates(),
        topRankLevel(),
        loadMembers(ids),
        openFees(ids),
    ]);
    const out: Record<string, string> = {};
    for (const m of members) {
        if (!isAssociationLevel(user.role) && m.churchId !== user.churchId) continue;
        out[m.id] = describeFee(
            m,
            fees.find((f) => f.userId === m.id),
            rates,
            top,
        ).status;
    }
    return out;
}

/** One church's members with what each owes for their next exam, a page at a time. */
export async function listFees(
    user: AuthUser,
    q: { page?: number; pageSize?: number; search?: string; churchId?: string },
) {
    const churchId = scopeChurch(user, q.churchId);
    const page = q.page ?? 1;
    const size = q.pageSize ?? 25;
    const [rates, top] = await Promise.all([loadRates(), topRankLevel()]);

    let query = supabase
        .from('users')
        .select('id, firstName, lastName, raNumber, churchId, role, status, ranks(name, level)', { count: 'exact' })
        .eq('churchId', churchId)
        .in('role', ['RA', 'CHURCH_ADMIN'])
        .eq('status', 'ACTIVE')
        .order('lastName', { ascending: true })
        .range((page - 1) * size, page * size - 1);
    const search = buildSearchFilter(q.search, ['firstName', 'lastName', 'raNumber']);
    if (search) query = query.or(search);
    const { data, count, error } = await query;
    if (error) throw new AppError(error.message, 500);
    const members = (data ?? []) as MemberRow[];
    const fees = await openFees(members.map((m) => m.id));

    const rows = members.map((m) =>
        describeFee(
            m,
            fees.find((f) => f.userId === m.id),
            rates,
            top,
        ),
    );

    // church-wide totals (all members, not just this page)
    let unpaid = 0;
    let part = 0;
    let owed = 0;
    let paidCount = 0;
    for (let from = 0; ; from += PAGE) {
        const { data: all } = await supabase
            .from('users')
            .select('id, firstName, lastName, raNumber, churchId, role, status, ranks(name, level)')
            .eq('churchId', churchId)
            .in('role', ['RA', 'CHURCH_ADMIN'])
            .eq('status', 'ACTIVE')
            .range(from, from + PAGE - 1);
        const batch = (all ?? []) as MemberRow[];
        const batchFees = await openFees(batch.map((m) => m.id));
        for (const m of batch) {
            const d = describeFee(
                m,
                batchFees.find((f) => f.userId === m.id),
                rates,
                top,
            );
            if (d.status === 'UNPAID') {
                unpaid += 1;
                owed += d.amount;
            } else if (d.status === 'PART') {
                part += 1;
                owed += amountOwed(d.amount, d.amountPaid);
            } else if (d.status === 'PAID') paidCount += 1;
        }
        if (batch.length < PAGE) break;
    }
    return {
        rows,
        total: count ?? rows.length,
        page,
        pageSize: size,
        summary: { unpaid, part, paid: paidCount, owed },
    };
}

/**
 * Everyone who has paid an exam fee for a church, newest first, whatever their state now: a member whose fee was used
 * up by sitting the exam, or who has since moved on or been suspended, still shows here as having paid.
 */
export async function listPaidFees(
    user: AuthUser,
    q: { page?: number; pageSize?: number; search?: string; churchId?: string },
) {
    const churchId = scopeChurch(user, q.churchId);
    const page = q.page ?? 1;
    const size = q.pageSize ?? 25;

    let onlyUsers: string[] | null = null;
    const search = buildSearchFilter(q.search, ['firstName', 'lastName', 'raNumber']);
    if (search) {
        const { data } = await supabase.from('users').select('id').eq('churchId', churchId).or(search).limit(500);
        onlyUsers = (data ?? []).map((u: { id: string }) => u.id);
        if (onlyUsers.length === 0) return { rows: [], total: 0, page, pageSize: size, summary: { count: 0, sum: 0 } };
    }

    let query = supabase
        .from('exam_fees')
        .select('*', { count: 'exact' })
        .eq('churchId', churchId)
        .eq('status', 'PAID')
        .order('paidAt', { ascending: false })
        .range((page - 1) * size, page * size - 1);
    if (onlyUsers) query = query.in('userId', onlyUsers);
    const { data, count, error } = await query;
    if (error) throw new AppError(error.message, 500);
    const fees = (data ?? []) as FeeRow[];
    const members = await loadMembers([...new Set(fees.map((f) => f.userId))]);
    const byId = new Map(members.map((m) => [m.id, m]));

    const rows = fees.map((f) => {
        const m = byId.get(f.userId);
        return {
            id: f.id,
            userId: f.userId,
            firstName: m?.firstName ?? 'Former',
            lastName: m?.lastName ?? 'member',
            raNumber: m?.raNumber ?? '',
            rankLevel: f.rankLevel,
            category: f.category,
            amount: Number(f.amount),
            method: (f.paidMethod as string | undefined) ?? 'ONLINE',
            paidAt: (f.paidAt as string | undefined) ?? null,
            paymentId: (f.paymentId as string | null | undefined) ?? null,
            used: f.attemptId !== null && f.attemptId !== undefined,
        };
    });

    let sum = 0;
    let total = 0;
    for (let from = 0; ; from += PAGE) {
        const { data: all } = await supabase
            .from('exam_fees')
            .select('amount')
            .eq('churchId', churchId)
            .eq('status', 'PAID')
            .range(from, from + PAGE - 1);
        const batch = (all ?? []) as { amount: number }[];
        for (const f of batch) sum += Number(f.amount);
        total += batch.length;
        if (batch.length < PAGE) break;
    }
    return { rows, total: count ?? rows.length, page, pageSize: size, summary: { count: total, sum } };
}

/**
 * One checkout for the exam fees of the chosen members: the full balance of each, or an instalment of each. The total
 * is worked out here, never sent by the browser, and what each member is charged is saved so settling applies exactly it.
 */
export async function startExamFeePayment(req: Request, userIds: string[], instalment: Instalment = 'FULL') {
    const ids = [...new Set(userIds)];
    const members = await loadMembers(ids);
    assertPayable(req.user, members, ids);
    const fees = await ensureFees(members);
    const pending = fees.filter((f) => f.status === 'PENDING');
    if (pending.length === 0) throw new AppError('The exam fees for these members are already paid.', 400);
    const itemAmounts: Record<string, number> = {};
    for (const f of pending) {
        const part = instalmentAmount(Number(f.amount), Number(f.amountPaid), instalment);
        if (part > 0) itemAmounts[f.id] = part;
    }
    const charged = pending.filter((f) => itemAmounts[f.id] !== undefined);
    const total = Math.round(Object.values(itemAmounts).reduce((sum, n) => sum + Math.round(n * 100), 0)) / 100;
    if (charged.length === 0 || total <= 0)
        throw new AppError('The exam fees for these members are already paid.', 400);
    const churchId = isAssociationLevel(req.user.role) ? (members[0]?.churchId ?? null) : req.user.churchId;
    return beginCheckout(req, {
        purpose: 'EXAM_FEES',
        targetId: crypto.randomUUID(),
        amount: total,
        churchId,
        programmeId: null,
        label: `Exam fees for ${charged.length} member${charged.length === 1 ? '' : 's'}${instalment === 'FULL' ? '' : ' (part payment)'}`,
        items: charged.map((f) => f.id),
        itemAmounts,
        instalment,
    });
}

/** Association only: cash or transfer received outside the app. */
export async function recordExamFees(req: Request, userIds: string[]) {
    const ids = [...new Set(userIds)];
    const members = await loadMembers(ids);
    assertPayable(req.user, members, ids);
    const fees = await ensureFees(members);
    const pending = fees.filter((f) => f.status === 'PENDING');
    if (pending.length === 0) throw new AppError('The exam fees for these members are already paid.', 400);
    // each voucher is settled for its own price, so every update carries that voucher's amount
    const paidAt = new Date().toISOString();
    for (const f of pending) {
        const { error } = await supabase
            .from('exam_fees')
            .update({
                status: 'PAID',
                amountPaid: Number(f.amount),
                paidMethod: 'MANUAL',
                recordedBy: req.user.id,
                paidAt,
            })
            .eq('id', f.id)
            .eq('status', 'PENDING');
        if (error) throw new AppError('Could not record the payment.', 500);
    }
    const total = pending.reduce((sum, f) => sum + Number(f.amount) - Number(f.amountPaid), 0);
    await logAudit({
        userId: req.user.id,
        action: 'EXAM_FEE_RECORD',
        resource: 'exam_fees',
        resourceId: pending[0].id,
        details: { members: pending.length, total },
        req,
    });
    return { recorded: pending.length, total };
}

// ---------- the gate on starting an exam ----------

export interface Access {
    ok: boolean;
    reason?: string;
    /** The paid voucher this sitting will use up. */
    feeId?: string;
    /** What would unlock it, for the page to offer a Pay button. */
    needs?: 'DUES' | 'EXAM_FEE';
    /** What is still owed. */
    amount?: number;
    /** The fee's full price and what is already paid, so the page can offer part payments. */
    price?: number;
    paid?: number;
    /** The member's fee for this exam is paid and will be used when they start. */
    feePaid?: boolean;
}

/** What blocks this member from starting exams right now, loaded once so a list of exams doesn't repeat the lookups. */
export async function accessContext(user: AuthUser) {
    if (!env.ENFORCE_EXAM_PAYMENTS || isAssociationLevel(user.role)) return { enforced: false as const };
    const year = new Date().getFullYear();
    let duesProblem: string | null = null;
    if (user.churchId) {
        const { data: y } = await supabase.from('dues_years').select('id').eq('year', year).maybeSingle();
        if (y) {
            const { data: row } = await supabase
                .from('church_dues')
                .select('amountDue, amountPaid, examsAllowedAt')
                .eq('duesYearId', y.id)
                .eq('churchId', user.churchId)
                .maybeSingle();
            if (duesBlockExam(true, row ?? null)) {
                const need = duesNeededForExams(Number(row?.amountDue ?? 0));
                duesProblem =
                    row && Number(row.amountPaid) > 0
                        ? `Your church has paid ${money(Number(row.amountPaid))} of its ${year} annual dues (${money(Number(row.amountDue))}). At least half (${money(need)}) must be paid, or the association must allow exams, before you can start.`
                        : `Your church's ${year} annual dues are not paid yet. At least half (${money(need)}) must be paid before you can start. Ask your church admin to pay.`;
            }
        }
    }
    const [rates, vouchers] = await Promise.all([loadRates(), openFees([user.id])]);
    return { enforced: true as const, duesProblem, rates, vouchers };
}

export type AccessContext = Awaited<ReturnType<typeof accessContext>>;

/** Can this member start this exam, as far as payments go? (Rank eligibility is checked separately.) */
export function accessFor(ctx: AccessContext, exam: { title?: string; rankLevel?: number | null }): Access {
    if (!ctx.enforced) return { ok: true };
    if (ctx.duesProblem) return { ok: false, reason: ctx.duesProblem, needs: 'DUES' };
    if (!exam.rankLevel) return { ok: true };
    const rate = rateFor(exam.rankLevel, ctx.rates);
    if (!rate || rate.amount <= 0) return { ok: true };
    const voucher = ctx.vouchers.find((v) => v.rankLevel === exam.rankLevel);
    if (
        voucher &&
        feeUsable({
            amount: Number(voucher.amount),
            amountPaid: Number(voucher.amountPaid),
            allowedAt: voucher.allowedAt,
        })
    ) {
        return { ok: true, feeId: voucher.id, feePaid: voucher.status === 'PAID', amount: Number(voucher.amount) };
    }
    if (voucher && isPartPaid(Number(voucher.amount), Number(voucher.amountPaid))) {
        const left = amountOwed(Number(voucher.amount), Number(voucher.amountPaid));
        return {
            ok: false,
            needs: 'EXAM_FEE',
            amount: left,
            price: Number(voucher.amount),
            paid: Number(voucher.amountPaid),
            reason: `Part of the exam fee is paid (${money(Number(voucher.amountPaid))} of ${money(Number(voucher.amount))}). Pay the remaining ${money(left)}, or ask the association to allow your exam.`,
        };
    }
    return {
        ok: false,
        needs: 'EXAM_FEE',
        amount: rate.amount,
        price: rate.amount,
        paid: 0,
        reason: `The exam fee of ${money(rate.amount)} is not paid yet. Your church admin can pay it for you.`,
    };
}

/** Throws a 402 when payments stop the exam; otherwise returns the voucher to use up (if any). */
export async function assertCanStart(user: AuthUser, exam: { title?: string; rankLevel?: number | null }) {
    const access = accessFor(await accessContext(user), exam);
    if (!access.ok) throw new AppError(access.reason ?? 'Payment is required before this exam.', 402);
    return access.feeId ?? null;
}

/**
 * Gives back the voucher a deleted attempt used up, so a reset exam does not ask the member to pay again. Skipped when
 * the member already has another unused voucher for that rank (one open voucher per rank), which then serves.
 */
export async function releaseFee(attemptId: string): Promise<'released' | 'none' | 'already-open'> {
    const { data: used } = await supabase
        .from('exam_fees')
        .select('id, userId, rankLevel')
        .eq('attemptId', attemptId)
        .maybeSingle();
    if (!used) return 'none';
    const { data: open } = await supabase
        .from('exam_fees')
        .select('id')
        .eq('userId', used.userId)
        .eq('rankLevel', used.rankLevel)
        .is('attemptId', null)
        .maybeSingle();
    if (open) return 'already-open';
    await supabase.from('exam_fees').update({ attemptId: null }).eq('id', used.id);
    return 'released';
}

/** Uses up the voucher for the attempt just created. Only the first call wins. */
export async function consumeFee(feeId: string, attemptId: string) {
    await supabase.from('exam_fees').update({ attemptId }).eq('id', feeId).is('attemptId', null);
}

// ---------- rates ----------
export async function updateRate(req: Request, id: string, amount: number) {
    const { data, error } = await supabase.from('exam_fee_rates').update({ amount }).eq('id', id).select().single();
    if (error || !data) throw new AppError('Fee not found', 404);
    await logAudit({
        userId: req.user.id,
        action: 'EXAM_FEE_RATE_UPDATE',
        resource: 'exam_fee_rates',
        resourceId: id,
        details: { category: data.category, amount },
        req,
    });
    return data;
}

// ---------- the association lets a part-paid member sit ----------

/** Association only: let one member sit their exam although their exam fee is only part paid (or take that back). */
export async function allowExamFor(req: Request, userId: string, allow: boolean) {
    if (!isAssociationLevel(req.user.role)) throw new AppError('Only the association can allow an exam.', 403);
    const { data: fee } = await supabase
        .from('exam_fees')
        .select('*')
        .eq('userId', userId)
        .is('attemptId', null)
        .maybeSingle();
    if (!fee) {
        if (allow) throw new AppError('Nothing has been paid yet. Only a part-paid fee can be allowed.', 409);
        return { allowed: false };
    }
    if (allow && !isPartPaid(Number(fee.amount), Number(fee.amountPaid))) {
        throw new AppError(
            Number(fee.amountPaid) >= Number(fee.amount)
                ? 'The fee is fully paid, so no permission is needed.'
                : 'Nothing has been paid yet. Only a part-paid fee can be allowed.',
            409,
        );
    }
    const { error } = await supabase
        .from('exam_fees')
        .update(
            allow
                ? { allowedBy: req.user.id, allowedAt: new Date().toISOString() }
                : { allowedBy: null, allowedAt: null },
        )
        .eq('id', fee.id);
    if (error) throw new AppError('Could not change the permission.', 500);
    await logAudit({
        userId: req.user.id,
        action: allow ? 'EXAM_FEE_ALLOW' : 'EXAM_FEE_ALLOW_WITHDRAW',
        resource: 'exam_fees',
        resourceId: fee.id,
        details: { member: userId, paid: Number(fee.amountPaid), price: Number(fee.amount) },
        req,
    });
    return { allowed: allow };
}
