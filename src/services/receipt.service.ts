import { supabase } from '../config/supabase.js';
import { isAssociationLevel } from '../domain/roles.js';
import type { AuthUser } from '../types/auth.js';
import { AppError } from '../utils/AppError.js';

interface PayRow {
    id: string;
    purpose: 'DUES' | 'REGISTRATION' | 'TEAM' | 'EXAM_FEES' | 'ORG_EXAM';
    targetId: string;
    churchId: string | null;
    payerId: string | null;
    amount: number;
    /** The gateway charge the payer added on top of the price (0 on older payments). */
    payerFee?: number | string | null;
    currency: string;
    status: string;
    paidAt: string | null;
    chargeId: string | null;
    items: string[] | null;
}

const PURPOSE_NAME = {
    DUES: 'Annual dues',
    REGISTRATION: 'Programme fee',
    TEAM: 'Team fee',
    EXAM_FEES: 'Exam fees',
    ORG_EXAM: 'Exam fee',
} as const;

const forbid = () => new AppError('You cannot see this payment.', 403);

/** Paid payments the person made, or for a church admin everything their church paid, newest first. */
export async function listMyPayments(user: AuthUser) {
    let q = supabase
        .from('online_payments')
        .select('id, purpose, amount, currency, paidAt')
        .eq('status', 'PAID')
        .order('paidAt', { ascending: false })
        .limit(50);
    if (isAssociationLevel(user.role)) return [];
    q = user.role === 'CHURCH_ADMIN' && user.churchId ? q.eq('churchId', user.churchId) : q.eq('payerId', user.id);
    const { data } = await q;
    return (data ?? []).map((p) => ({
        ...p,
        amount: Number(p.amount),
        label: PURPOSE_NAME[p.purpose as PayRow['purpose']],
    }));
}

/** The printable receipt for one paid online payment: who paid, for what, how much, and the references. */
export async function receiptFor(user: AuthUser, id: string) {
    const { data } = await supabase.from('online_payments').select('*').eq('id', id).maybeSingle();
    const pay = data as PayRow | null;
    if (!pay || pay.status !== 'PAID') throw new AppError('No paid payment found.', 404);

    let lines: { description: string; amount: number }[] = [];
    let memberIds: string[] = [];

    if (pay.purpose === 'EXAM_FEES') {
        const { data: fees } = await supabase
            .from('exam_fees')
            .select('userId, amount, rankLevel, category')
            .in('id', pay.items?.length ? pay.items : ['none']);
        memberIds = (fees ?? []).map((f) => f.userId);
        const [{ data: users }, { data: ranks }] = await Promise.all([
            supabase
                .from('users')
                .select('id, firstName, lastName, raNumber')
                .in('id', memberIds.length ? memberIds : ['none']),
            supabase.from('ranks').select('name, level'),
        ]);
        lines = (fees ?? []).map((f) => {
            const u = (users ?? []).find((x) => x.id === f.userId);
            const rank = (ranks ?? []).find((r) => r.level === f.rankLevel)?.name ?? `Level ${f.rankLevel}`;
            return {
                description: `${u ? `${u.firstName} ${u.lastName} (${u.raNumber})` : 'Member'} — exam fee, ${rank}`,
                amount: Number(f.amount),
            };
        });
    } else if (pay.purpose === 'ORG_EXAM') {
        const { data: entry } = await supabase
            .from('exam_entries')
            .select('examId, userId')
            .eq('id', pay.targetId)
            .maybeSingle();
        memberIds = entry ? [entry.userId] : [];
        const { data: ex } = entry
            ? await supabase.from('exams').select('title, organisationId').eq('id', entry.examId).maybeSingle()
            : { data: null };
        const { data: org } = ex?.organisationId
            ? await supabase.from('organisations').select('name').eq('id', ex.organisationId).maybeSingle()
            : { data: null };
        lines = [
            {
                description: `${ex?.title ?? 'Exam'} — exam fee${org ? `, ${org.name}` : ''}`,
                amount: Number(pay.amount),
            },
        ];
    } else if (pay.purpose === 'DUES') {
        const { data: row } = await supabase
            .from('church_dues')
            .select('duesYearId')
            .eq('id', pay.targetId)
            .maybeSingle();
        const { data: y } = row
            ? await supabase.from('dues_years').select('year').eq('id', row.duesYearId).maybeSingle()
            : { data: null };
        lines = [{ description: `Annual dues ${y?.year ?? ''}`.trim(), amount: Number(pay.amount) }];
    } else if (pay.purpose === 'REGISTRATION') {
        const { data: reg } = await supabase
            .from('programme_registrations')
            .select('programmeId, userId')
            .eq('id', pay.targetId)
            .maybeSingle();
        memberIds = reg ? [reg.userId] : [];
        const [{ data: p }, { data: u }] = await Promise.all([
            reg ? supabase.from('programmes').select('title').eq('id', reg.programmeId).maybeSingle() : { data: null },
            reg
                ? supabase.from('users').select('firstName, lastName').eq('id', reg.userId).maybeSingle()
                : { data: null },
        ]);
        lines = [
            {
                description: `${p?.title ?? 'Programme'} — registration fee${u ? `, ${u.firstName} ${u.lastName}` : ''}`,
                amount: Number(pay.amount),
            },
        ];
    } else {
        const { data: t } = await supabase
            .from('programme_teams')
            .select('name, programmeId')
            .eq('id', pay.targetId)
            .maybeSingle();
        const { data: p } = t
            ? await supabase.from('programmes').select('title').eq('id', t.programmeId).maybeSingle()
            : { data: null };
        lines = [
            { description: `${p?.title ?? 'Programme'} — team fee, ${t?.name ?? 'team'}`, amount: Number(pay.amount) },
        ];
    }

    const mine = pay.payerId === user.id;
    const church = user.role === 'CHURCH_ADMIN' && pay.churchId === user.churchId;
    const member = memberIds.includes(user.id);
    if (!mine && !church && !member && !isAssociationLevel(user.role)) throw forbid();

    const [{ data: payer }, { data: churchRow }] = await Promise.all([
        pay.payerId
            ? supabase.from('users').select('firstName, lastName, raNumber').eq('id', pay.payerId).maybeSingle()
            : { data: null },
        pay.churchId ? supabase.from('churches').select('name').eq('id', pay.churchId).maybeSingle() : { data: null },
    ]);

    return {
        id: pay.id,
        receiptNo: `OGBA-${pay.id.replace(/-/g, '').slice(0, 8).toUpperCase()}`,
        purpose: pay.purpose,
        label: PURPOSE_NAME[pay.purpose],
        amount: Number(pay.amount),
        fee: Number(pay.payerFee ?? 0),
        total: Math.round(Number(pay.amount) * 100 + Number(pay.payerFee ?? 0) * 100) / 100,
        currency: pay.currency,
        paidAt: pay.paidAt,
        chargeId: pay.chargeId,
        paidBy: payer ? `${payer.firstName} ${payer.lastName}` : null,
        church: churchRow?.name ?? null,
        lines,
    };
}
