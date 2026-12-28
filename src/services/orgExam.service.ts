import { Request } from 'express';
import { supabase } from '../config/supabase.js';
import { canSitExam } from '../domain/orgScope.js';
import { ledgerBalance, payoutProblem, splitOrgPayment } from '../domain/onlinePayment.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { beginCheckout } from './onlinePayment.service.js';
import { membershipsOf } from './orgMembership.service.js';

const money = (n: number) => `₦${Number(n).toLocaleString('en-NG')}`;

interface OrgExam {
    id: string;
    title: string;
    status: string;
    organisationId: string | null;
    fee: number | null;
}
interface Entry {
    id: string;
    examId: string;
    status: 'PENDING' | 'PAID';
    amount: number;
    paymentId?: string | null;
}

/** What stops (or allows) this person sitting this organisation exam, as far as its price goes. Pure. */
export function orgExamAccess(exam: { id: string; fee: number | null }, entry: { status: string } | undefined) {
    const fee = Number(exam.fee ?? 0);
    if (fee <= 0 || entry?.status === 'PAID') return { ok: true as const, feePaid: fee > 0 };
    return {
        ok: false as const,
        needs: 'ORG_EXAM' as const,
        examId: exam.id,
        amount: fee,
        reason: `This exam costs ${money(fee)}. Pay to sit it.`,
    };
}

/** The person's entries for organisation exams, keyed by exam id. */
export async function myEntries(userId: string): Promise<Map<string, Entry>> {
    const { data } = await supabase
        .from('exam_entries')
        .select('id, examId, status, amount, paymentId')
        .eq('userId', userId);
    return new Map(((data ?? []) as Entry[]).map((e) => [e.examId, e]));
}

/** Throws 402 when an organisation exam is priced and not yet paid for. Resuming a started sitting never gets here. */
export async function assertOrgExamPaid(userId: string, exam: { id: string; fee: number | null }) {
    const entry = (await myEntries(userId)).get(exam.id);
    const access = orgExamAccess(exam, entry);
    if (!access.ok) throw new AppError(access.reason, 402);
}

/** One checkout for the candidate's own exam. The price and the split are worked out here, never sent by the browser. */
export async function startOrgExamPayment(req: Request, examId: string) {
    const { data: exam } = await supabase
        .from('exams')
        .select('id, title, status, organisationId, fee')
        .eq('id', examId)
        .maybeSingle();
    const e = exam as OrgExam | null;
    const memberOrgs = (await membershipsOf(req.user.id)).member;
    if (!e || !e.organisationId || !canSitExam(req.user, e, memberOrgs)) throw new AppError('Exam not found', 404);
    if (!['PUBLISHED', 'PAUSED'].includes(e.status)) throw new AppError('This exam is not open yet.', 400);
    const price = Number(e.fee ?? 0);
    if (price <= 0) throw new AppError('This exam is free. You can start it straight away.', 400);

    const { data: org } = await supabase
        .from('organisations')
        .select('id, feePerHead')
        .eq('id', e.organisationId)
        .single();
    const { platformFee, orgAmount } = splitOrgPayment(price, Number(org?.feePerHead ?? 0));

    const { data: existing } = await supabase
        .from('exam_entries')
        .select('id, status')
        .eq('examId', examId)
        .eq('userId', req.user.id)
        .maybeSingle();
    if (existing?.status === 'PAID') throw new AppError('You have already paid for this exam.', 400);
    let entryId = existing?.id as string | undefined;
    const snapshot = { amount: price, platformFee, orgAmount };
    if (entryId) {
        await supabase.from('exam_entries').update(snapshot).eq('id', entryId); // a price change before paying applies
    } else {
        const { data: created, error } = await supabase
            .from('exam_entries')
            .insert({ examId, userId: req.user.id, organisationId: e.organisationId, status: 'PENDING', ...snapshot })
            .select('id')
            .single();
        if (error || !created) throw new AppError('Could not start the payment. Please try again.', 500);
        entryId = created.id as string;
    }

    return beginCheckout(req, {
        purpose: 'ORG_EXAM',
        targetId: entryId,
        amount: price,
        churchId: null,
        programmeId: null,
        label: e.title,
        organisationId: e.organisationId,
        platformFee,
        orgAmount,
    });
}

/**
 * Settles a paid organisation exam: the entry becomes PAID and the organisation is credited its share, once.
 * Safe to run again for the same payment (a redelivery after a half-finished first try completes it).
 */
export async function applyOrgExam(pay: {
    id: string;
    targetId: string;
    organisationId?: string | null;
    orgAmount?: number | null;
}): Promise<'applied' | 'nothing-owed'> {
    const { data: entry } = await supabase.from('exam_entries').select('*').eq('id', pay.targetId).maybeSingle();
    if (!entry) throw new AppError('Exam entry missing', 500);
    const orgId = (pay.organisationId ?? entry.organisationId) as string;
    const credit = Number(pay.orgAmount ?? entry.orgAmount ?? 0);

    if (entry.status === 'PAID' && entry.paymentId !== pay.id) return 'nothing-owed'; // paid by another payment: refund this one
    if (entry.status === 'PENDING') {
        const { error } = await supabase
            .from('exam_entries')
            .update({ status: 'PAID', paymentId: pay.id, paidAt: new Date().toISOString() })
            .eq('id', entry.id)
            .eq('status', 'PENDING');
        if (error) throw new AppError('Could not record the payment.', 500);
    }
    const { data: credited } = await supabase
        .from('org_ledger')
        .select('id')
        .eq('paymentId', pay.id)
        .eq('kind', 'CHARGE')
        .maybeSingle();
    if (!credited) {
        const { error } = await supabase.from('org_ledger').insert({
            organisationId: orgId,
            kind: 'CHARGE',
            amount: credit,
            paymentId: pay.id,
            createdAt: new Date().toISOString(),
        });
        if (error) throw new AppError('Could not credit the organisation.', 500);
    }
    return 'applied';
}

// ---------- money views and payouts ----------
export interface OrgMoney {
    organisationId: string;
    feePerHead: number;
    candidatesPaid: number;
    gross: number;
    platformFees: number;
    earned: number;
    paidOut: number;
    balance: number;
}

export async function orgMoney(orgId: string): Promise<OrgMoney> {
    const [{ data: org }, { data: pays }, { data: ledger }] = await Promise.all([
        supabase.from('organisations').select('id, feePerHead').eq('id', orgId).maybeSingle(),
        supabase
            .from('online_payments')
            .select('amount, platformFee, orgAmount')
            .eq('organisationId', orgId)
            .eq('purpose', 'ORG_EXAM')
            .eq('status', 'PAID'),
        supabase.from('org_ledger').select('kind, amount').eq('organisationId', orgId),
    ]);
    if (!org) throw new AppError('Organisation not found', 404);
    const p = pays ?? [];
    const rows = ledger ?? [];
    const cents = (n: number) => Math.round(n * 100);
    const sum = (xs: (number | string | null | undefined)[]) =>
        xs.reduce<number>((s, x) => s + cents(Number(x ?? 0)), 0) / 100;
    return {
        organisationId: orgId,
        feePerHead: Number(org.feePerHead),
        candidatesPaid: p.length,
        gross: sum(p.map((x) => x.amount)),
        platformFees: sum(p.map((x) => x.platformFee)),
        earned: sum(rows.filter((r) => r.kind === 'CHARGE' || r.kind === 'ADJUSTMENT').map((r) => r.amount)),
        paidOut: -sum(rows.filter((r) => r.kind === 'PAYOUT').map((r) => r.amount)),
        balance: ledgerBalance(rows),
    };
}

/** Recent payments (who, which exam, price, our fee, their share) and payouts, newest first. */
export async function orgStatement(orgId: string) {
    const [{ data: pays }, { data: payouts }] = await Promise.all([
        supabase
            .from('online_payments')
            .select('id, targetId, payerId, amount, platformFee, orgAmount, paidAt')
            .eq('organisationId', orgId)
            .eq('purpose', 'ORG_EXAM')
            .eq('status', 'PAID')
            .order('paidAt', { ascending: false })
            .limit(100),
        supabase
            .from('org_ledger')
            .select('id, amount, reference, note, createdAt')
            .eq('organisationId', orgId)
            .eq('kind', 'PAYOUT')
            .order('createdAt', { ascending: false })
            .limit(100),
    ]);
    const list = pays ?? [];
    const payerIds = [...new Set(list.map((p) => p.payerId).filter(Boolean))] as string[];
    const entryIds = list.map((p) => p.targetId);
    const [{ data: users }, { data: entries }] = await Promise.all([
        supabase
            .from('users')
            .select('id, firstName, lastName, raNumber')
            .in('id', payerIds.length ? payerIds : ['none']),
        supabase
            .from('exam_entries')
            .select('id, examId')
            .in('id', entryIds.length ? entryIds : ['none']),
    ]);
    const examIds = [...new Set((entries ?? []).map((e) => e.examId))];
    const { data: exams } = await supabase
        .from('exams')
        .select('id, title')
        .in('id', examIds.length ? examIds : ['none']);
    const userOf = new Map((users ?? []).map((u) => [u.id, u]));
    const examOf = new Map((exams ?? []).map((x) => [x.id, x.title]));
    const entryExam = new Map((entries ?? []).map((e) => [e.id, e.examId]));
    return {
        payments: list.map((p) => {
            const u = p.payerId ? userOf.get(p.payerId) : undefined;
            return {
                id: p.id,
                candidate: u ? `${u.firstName} ${u.lastName}` : 'Candidate',
                raNumber: u?.raNumber ?? '',
                exam: examOf.get(entryExam.get(p.targetId) ?? '') ?? 'Exam',
                amount: Number(p.amount),
                platformFee: Number(p.platformFee ?? 0),
                orgAmount: Number(p.orgAmount ?? 0),
                paidAt: p.paidAt,
            };
        }),
        payouts: (payouts ?? []).map((x) => ({ ...x, amount: -Number(x.amount) })),
    };
}

/** The system admin records a payout made outside the app (bank transfer). Reduces what we owe. */
export async function recordPayout(
    req: Request,
    orgId: string,
    input: { amount: number; reference: string; note?: string | null; idempotencyKey?: string | null },
) {
    // The balance check and the insert happen together inside the database (migration 0020), under a lock on the
    // organisation, so two requests at once can never pay out more than is owed. The same key twice records once.
    const { data, error } = await supabase.rpc('record_org_payout', {
        p_org: orgId,
        p_amount: input.amount,
        p_reference: input.reference,
        p_note: input.note ?? null,
        p_key: input.idempotencyKey ?? null,
        p_actor: req.user.id,
    });
    if (error) {
        const msg = String(error.message ?? '');
        if (msg.includes('PAYOUT_EXCEEDS_BALANCE')) {
            const owed = Number(msg.split('PAYOUT_EXCEEDS_BALANCE:')[1]);
            throw new AppError(
                payoutProblem(input.amount, Number.isFinite(owed) ? owed : 0) ?? 'That is more than is owed.',
                400,
            );
        }
        if (msg.includes('PAYOUT_INVALID_AMOUNT')) throw new AppError('Enter an amount above zero.', 400);
        if (msg.includes('ORG_NOT_FOUND')) throw new AppError('Organisation not found', 404);
        throw new AppError('Could not record the payout.', 500);
    }
    const row = (Array.isArray(data) ? data[0] : data) as {
        out_id: string;
        out_balance: number;
        out_duplicate: boolean;
    };
    if (!row) throw new AppError('Could not record the payout.', 500);
    if (!row.out_duplicate)
        await logAudit({
            userId: req.user.id,
            action: 'ORG_PAYOUT',
            resource: 'organisations',
            resourceId: orgId,
            details: { amount: input.amount, reference: input.reference, ledgerId: row.out_id },
            req,
        });
    return { balance: Number(row.out_balance), duplicate: row.out_duplicate };
}

/** Our own income: the fee we kept, by month, across every organisation. */
export async function platformEarnings() {
    const { data } = await supabase
        .from('online_payments')
        .select('platformFee, amount, paidAt')
        .eq('purpose', 'ORG_EXAM')
        .eq('status', 'PAID');
    const months = new Map<string, { month: string; candidates: number; gross: number; fees: number }>();
    for (const p of data ?? []) {
        const month = String(p.paidAt ?? '').slice(0, 7) || 'unknown';
        const row = months.get(month) ?? { month, candidates: 0, gross: 0, fees: 0 };
        row.candidates += 1;
        row.gross = Math.round((row.gross + Number(p.amount)) * 100) / 100;
        row.fees = Math.round((row.fees + Number(p.platformFee ?? 0)) * 100) / 100;
        months.set(month, row);
    }
    const rows = [...months.values()].sort((a, b) => b.month.localeCompare(a.month));
    return { months: rows, totalFees: rows.reduce((s, r) => s + Math.round(r.fees * 100), 0) / 100 };
}
