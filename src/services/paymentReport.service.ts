import { supabase } from '../config/supabase.js';
import {
    GatewayRule,
    inRange,
    isOnlineNote,
    Method,
    onlineNoteId,
    PaymentLine,
    resolveGatewayFee,
    gatewayPosition,
    Stream,
    summarise,
} from '../domain/paymentReport.js';
import { AppError } from '../utils/AppError.js';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- untyped selects
const PAGE = 1000;

/** Every row of a table, paged past the 1,000-row cap of a single request. */
async function all(table: string, columns = '*'): Promise<Row[]> {
    const out: Row[] = [];
    for (let from = 0; ; from += PAGE) {
        const { data, error } = await supabase
            .from(table)
            .select(columns)
            .order('id')
            .range(from, from + PAGE - 1);
        if (error) throw new AppError(`Could not read ${table}.`, 500);
        const batch = (data ?? []) as unknown as Row[];
        out.push(...batch);
        if (batch.length < PAGE) return out;
    }
}

export async function getGatewayRule(): Promise<GatewayRule> {
    const { data } = await supabase.from('payment_settings').select('*').eq('id', 1).maybeSingle();
    const n = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v));
    return { percent: n(data?.gatewayPercent), flat: n(data?.gatewayFlat), cap: n(data?.gatewayCap) };
}

export async function setGatewayRule(rule: GatewayRule, userId: string) {
    const row = {
        gatewayPercent: rule.percent,
        gatewayFlat: rule.flat,
        gatewayCap: rule.cap,
        updatedBy: userId,
        updatedAt: new Date().toISOString(),
    };
    const { data: existing } = await supabase.from('payment_settings').select('id').eq('id', 1).maybeSingle();
    const { error } = existing
        ? await supabase.from('payment_settings').update(row).eq('id', 1)
        : await supabase.from('payment_settings').insert({ id: 1, ...row });
    if (error) throw new AppError('Could not save the rate.', 500);
}

/** The system admin types in what Bachs really charged on one payment (from the Bachs statement). */
export async function setPaymentGatewayFee(paymentId: string, fee: number) {
    const { data: pay } = await supabase.from('online_payments').select('id, status').eq('id', paymentId).maybeSingle();
    if (!pay) throw new AppError('Payment not found', 404);
    if (pay.status !== 'PAID') throw new AppError('Only a paid payment has a gateway charge.', 400);
    const { error } = await supabase
        .from('online_payments')
        .update({ gatewayFee: fee, gatewayFeeSource: 'MANUAL' })
        .eq('id', paymentId);
    if (error) throw new AppError('Could not save the charge.', 500);
}

export interface ReportQuery {
    from?: string;
    to?: string;
    stream?: Stream;
    churchId?: string;
    method?: Method;
}

const STREAM_LABEL: Record<Stream, string> = {
    DUES: 'Annual dues',
    EXAM_FEES: 'Exam fees',
    PROGRAMME: 'Programme fee',
    TEAM: 'Team fee',
    ORG_EXAM: 'Organisation exam',
};
const purposeStream = (p: string): Stream => (p === 'REGISTRATION' ? 'PROGRAMME' : (p as Stream));

export async function buildPaymentReport(q: ReportQuery) {
    const [
        rule,
        payments,
        duesPays,
        duesRows,
        duesYears,
        fees,
        regs,
        teams,
        programmes,
        users,
        churches,
        orgs,
        ledger,
        withdrawalRows,
    ] = await Promise.all([
        getGatewayRule(),
        all('online_payments'),
        all('dues_payments'),
        all('church_dues'),
        all('dues_years'),
        all('exam_fees'),
        all('programme_registrations'),
        all('programme_teams'),
        all('programmes', 'id, title, fee'),
        all('users', 'id, firstName, lastName, raNumber, churchId'),
        all('churches', 'id, name'),
        all('organisations', 'id, name, code'),
        all('org_ledger'),
        all('gateway_withdrawals'),
    ]);

    const userById = new Map(users.map((u) => [u.id as string, u]));
    const churchName = new Map(churches.map((c) => [c.id as string, c.name as string]));
    const orgById = new Map(orgs.map((o) => [o.id as string, o]));
    const programmeById = new Map(programmes.map((p) => [p.id as string, p]));
    const yearOfDues = new Map(
        duesRows.map((r) => [r.id as string, duesYears.find((y) => y.id === r.duesYearId)?.year as number | undefined]),
    );
    const duesChurch = new Map(duesRows.map((r) => [r.id as string, r.churchId as string]));
    const nameOf = (id: string | null | undefined) => {
        const u = id ? userById.get(id) : undefined;
        return u ? `${u.firstName} ${u.lastName}` : '';
    };
    const church = (id: string | null | undefined) => ({
        churchId: id ?? null,
        church: id ? (churchName.get(id) ?? 'Unknown church') : '—',
    });

    const lines: PaymentLine[] = [];

    // ---- online: the authoritative record of every Bachs payment
    for (const p of payments.filter((x) => x.status === 'PAID')) {
        const stream = purposeStream(String(p.purpose));
        const gross = Number(p.amount);
        const gw = resolveGatewayFee(
            gross,
            {
                fee: p.gatewayFee === null || p.gatewayFee === undefined ? null : Number(p.gatewayFee),
                source: p.gatewayFeeSource ?? null,
            },
            rule,
        );
        const org = p.organisationId ? orgById.get(p.organisationId) : undefined;
        const payer = userById.get(p.payerId);
        const churchId = (p.churchId ?? payer?.churchId ?? null) as string | null;
        const ref = programmeById.get(p.programmeId)?.title;
        lines.push({
            id: p.id,
            paidAt: p.paidAt ?? p.createdAt,
            stream,
            method: 'ONLINE',
            ...church(churchId),
            organisationId: p.organisationId ?? null,
            organisation: org?.name ?? null,
            payer: nameOf(p.payerId),
            description: org
                ? `${STREAM_LABEL[stream]} · ${org.name}`
                : ref
                  ? `${STREAM_LABEL[stream]} · ${ref}`
                  : STREAM_LABEL[stream],
            reference: String(p.chargeId ?? p.checkoutId ?? p.id),
            gross,
            gatewayFee: gw.fee,
            gatewayFeeSource: gw.source,
            portalFee: stream === 'ORG_EXAM' ? Number(p.platformFee ?? 0) : 0,
            owedToOrganisation: stream === 'ORG_EXAM' ? Number(p.orgAmount ?? 0) : 0,
            recordedBy: null,
        });
    }

    // ---- recorded by hand: ledger rows that settlement did not write
    const manual = (stream: Stream, r: Row, extra: Partial<PaymentLine>): PaymentLine => ({
        id: r.id,
        paidAt: '',
        stream,
        method: 'MANUAL',
        churchId: null,
        church: '—',
        organisationId: null,
        organisation: null,
        payer: '',
        description: STREAM_LABEL[stream],
        reference: 'Recorded by hand',
        gross: 0,
        gatewayFee: 0,
        gatewayFeeSource: 'NONE',
        portalFee: 0,
        owedToOrganisation: 0,
        recordedBy: null,
        ...extra,
    });
    for (const d of duesPays.filter((x) => !isOnlineNote(x.note))) {
        const cid = duesChurch.get(d.churchDuesId) ?? null;
        lines.push(
            manual('DUES', d, {
                paidAt: d.createdAt,
                ...church(cid),
                payer: church(cid).church,
                description: `${STREAM_LABEL.DUES}${yearOfDues.get(d.churchDuesId) ? ` · ${yearOfDues.get(d.churchDuesId)}` : ''}`,
                reference: d.note || 'Recorded by hand',
                gross: Number(d.amount),
                recordedBy: nameOf(d.recordedBy) || null,
            }),
        );
    }
    for (const f of fees.filter((x) => x.paidMethod === 'MANUAL' && Number(x.amountPaid) > 0)) {
        lines.push(
            manual('EXAM_FEES', f, {
                paidAt: f.paidAt ?? f.createdAt,
                ...church(f.churchId),
                payer: nameOf(f.userId),
                description: `${STREAM_LABEL.EXAM_FEES} · rank ${f.rankLevel}`,
                gross: Number(f.amountPaid),
                recordedBy: nameOf(f.recordedBy) || null,
            }),
        );
    }
    for (const r of regs.filter((x) => Number(x.amountPaid) > 0 && !isOnlineNote(x.paymentNote))) {
        const u = userById.get(r.userId);
        lines.push(
            manual('PROGRAMME', r, {
                paidAt: r.paidAt ?? r.createdAt,
                ...church(u?.churchId),
                payer: nameOf(r.userId),
                description: `${STREAM_LABEL.PROGRAMME} · ${programmeById.get(r.programmeId)?.title ?? ''}`.trim(),
                reference: r.paymentNote || 'Recorded by hand',
                gross: Number(r.amountPaid),
                recordedBy: nameOf(r.paymentRecordedBy) || null,
            }),
        );
    }
    for (const t of teams.filter((x) => Number(x.amountPaid) > 0 && !isOnlineNote(x.paymentNote))) {
        lines.push(
            manual('TEAM', t, {
                paidAt: t.paidAt ?? t.createdAt,
                ...church(t.churchId),
                payer: t.name,
                description: `${STREAM_LABEL.TEAM} · ${programmeById.get(t.programmeId)?.title ?? ''}`.trim(),
                reference: t.paymentNote || 'Recorded by hand',
                gross: Number(t.amountPaid),
                recordedBy: nameOf(t.paymentRecordedBy) || null,
            }),
        );
    }

    const wanted = lines
        .filter((l) => inRange(l.paidAt, q.from, q.to))
        .filter((l) => !q.stream || l.stream === q.stream)
        .filter((l) => !q.method || l.method === q.method)
        .filter((l) => !q.churchId || l.churchId === q.churchId)
        .sort((a, b) => b.paidAt.localeCompare(a.paidAt));

    // ---- money held, not income
    const held = payments
        .filter((p) => p.status === 'REVIEW' && inRange(p.createdAt, q.from, q.to))
        .map((p) => ({
            id: p.id,
            createdAt: p.createdAt,
            stream: purposeStream(String(p.purpose)),
            amount: Number(p.amount),
            reason: p.reviewReason ?? '',
            resolved: !!p.resolvedAt,
            resolution: p.resolution ?? null,
        }));
    const pending = payments.filter((p) => p.status === 'PENDING' && inRange(p.createdAt, q.from, q.to));
    const expired = payments.filter((p) => p.status === 'EXPIRED' && inRange(p.createdAt, q.from, q.to));

    // ---- what is still owed (a snapshot of today, not of the period)
    const owedByChurch = new Map<string, { church: string; dues: number; examFees: number; programmes: number }>();
    const bucket = (id: string | null) => {
        const key = id ?? 'none';
        let b = owedByChurch.get(key);
        if (!b)
            owedByChurch.set(
                key,
                (b = {
                    church: id ? (churchName.get(id) ?? 'Unknown church') : '—',
                    dues: 0,
                    examFees: 0,
                    programmes: 0,
                }),
            );
        return b;
    };
    for (const r of duesRows) bucket(r.churchId).dues += Math.max(Number(r.amountDue) - Number(r.amountPaid), 0);
    for (const f of fees.filter((x) => x.status === 'PENDING'))
        bucket(f.churchId).examFees += Math.max(Number(f.amount) - Number(f.amountPaid ?? 0), 0);
    for (const r of regs.filter((x) => x.paymentStatus === 'PENDING' && !x.teamId)) {
        const fee = Number(programmeById.get(r.programmeId)?.fee ?? 0);
        bucket(userById.get(r.userId)?.churchId ?? null).programmes += Math.max(fee - Number(r.amountPaid), 0);
    }
    for (const t of teams.filter((x) => x.paymentStatus === 'PENDING')) {
        const fee = Number(programmeById.get(t.programmeId)?.fee ?? 0);
        bucket(t.churchId).programmes += Math.max(fee - Number(t.amountPaid), 0);
    }
    const outstanding = [...owedByChurch.values()]
        .map((b) => ({ ...b, total: b.dues + b.examFees + b.programmes }))
        .filter((b) => b.total > 0)
        .sort((a, b) => b.total - a.total);

    // ---- organisations: paid in, our fee, owed, paid out, balance
    const organisations = orgs
        .map((o) => {
            const org = wanted.filter((l) => l.organisationId === o.id);
            const entries = ledger.filter((e) => e.organisationId === o.id);
            return {
                id: o.id as string,
                name: o.name as string,
                code: o.code as string,
                paidIn: org.reduce((s, l) => s + l.gross, 0),
                portalFee: org.reduce((s, l) => s + l.portalFee, 0),
                owed: org.reduce((s, l) => s + l.owedToOrganisation, 0),
                payments: org.length,
                paidOut: entries.filter((e) => e.kind === 'PAYOUT').reduce((s, e) => s - Number(e.amount), 0),
                balance: entries.reduce((s, e) => s + Number(e.amount), 0),
            };
        })
        .filter((o) => o.payments > 0 || o.balance !== 0 || o.paidOut > 0);

    // ---- reconciliation: every paid online payment should have its counterpart record
    const noted = new Set<string>();
    for (const d of duesPays) {
        const id = onlineNoteId(d.note);
        if (id) noted.add(id);
    }
    for (const r of [...regs, ...teams]) {
        const id = onlineNoteId(r.paymentNote);
        if (id) noted.add(id);
    }
    for (const f of fees) if (f.paymentId) noted.add(f.paymentId);
    for (const e of ledger) if (e.kind === 'CHARGE' && e.paymentId) noted.add(e.paymentId);
    const unapplied = payments
        .filter((p) => p.status === 'PAID' && !noted.has(p.id) && inRange(p.paidAt ?? p.createdAt, q.from, q.to))
        .map((p) => ({
            id: p.id,
            paidAt: p.paidAt,
            stream: purposeStream(String(p.purpose)),
            amount: Number(p.amount),
        }));

    // ---- withdrawals to the bank, and where the rest of the money sits (all time, so it matches the gateway balance)
    const withdrawals = withdrawalRows
        .map((w) => ({
            id: w.id as string,
            withdrawnAt: w.withdrawnAt as string,
            amount: Number(w.amount),
            fee: Number(w.fee),
            reference: (w.reference as string | null) ?? null,
            note: (w.note as string | null) ?? null,
            recordedBy: nameOf(w.recordedBy as string | null) || null,
        }))
        .sort((a, b) => b.withdrawnAt.localeCompare(a.withdrawnAt));
    const inPeriod = withdrawals.filter((w) => inRange(w.withdrawnAt, q.from, q.to));
    const position = gatewayPosition(
        payments
            .filter((x) => x.status === 'PAID')
            .map((p) => {
                const gross = Number(p.amount);
                return {
                    amount: gross,
                    fee: resolveGatewayFee(
                        gross,
                        {
                            fee: p.gatewayFee === null || p.gatewayFee === undefined ? null : Number(p.gatewayFee),
                            source: p.gatewayFeeSource ?? null,
                        },
                        rule,
                    ).fee,
                };
            }),
        withdrawals,
    );

    return {
        period: { from: q.from ?? null, to: q.to ?? null },
        withdrawals: {
            list: inPeriod,
            totals: {
                count: inPeriod.length,
                withdrawn: inPeriod.reduce((s, w) => Math.round((s + w.amount) * 100) / 100, 0),
                fees: inPeriod.reduce((s, w) => Math.round((s + w.fee) * 100) / 100, 0),
            },
            position,
        },
        rule,
        summary: summarise(wanted),
        lines: wanted,
        held: {
            review: held,
            reviewTotal: held.filter((h) => !h.resolved).reduce((s, h) => s + h.amount, 0),
            pendingCount: pending.length,
            expiredCount: expired.length,
        },
        outstanding,
        organisations,
        reconciliation: { unapplied },
    };
}

export async function addWithdrawal(
    input: { withdrawnAt: string; amount: number; fee: number; reference?: string | null; note?: string | null },
    userId: string,
) {
    const { data, error } = await supabase
        .from('gateway_withdrawals')
        .insert({
            withdrawnAt: input.withdrawnAt,
            amount: input.amount,
            fee: input.fee,
            reference: input.reference ?? null,
            note: input.note ?? null,
            recordedBy: userId,
            createdAt: new Date().toISOString(),
        })
        .select('id')
        .single();
    if (error || !data) throw new AppError('Could not save the withdrawal.', 500);
    return data.id as string;
}

export async function removeWithdrawal(id: string) {
    const { data } = await supabase.from('gateway_withdrawals').delete().eq('id', id).select('id');
    if (!data || data.length === 0) throw new AppError('Withdrawal not found.', 404);
}
