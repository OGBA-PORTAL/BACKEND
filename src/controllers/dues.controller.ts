import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { duesStatus, duesTotals, DuesStatus } from '../domain/dues.js';
import { isPartPaid } from '../domain/onlinePayment.js';
import { isAssociationLevel } from '../domain/roles.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';
import { logAudit } from '../utils/auditLogger.js';

interface YearRow {
    id: string;
    year: number;
    amount: number;
    [key: string]: unknown;
}
interface DuesRow {
    id: string;
    duesYearId: string;
    churchId: string;
    amountDue: number;
    amountPaid: number;
    paymentStatus: DuesStatus;
    [key: string]: unknown;
}

const getYear = async (id: string): Promise<YearRow> => {
    const { data } = await supabase.from('dues_years').select('*').eq('id', id).single();
    if (!data) throw new AppError('Dues year not found', 404);
    return data as YearRow;
};

/**
 * The admin gives each church the amount it owes. Sets it for churches that have none yet and changes it for ones that
 * do (what was already paid is kept, and the status is worked out again).
 */
const applyAmounts = async (y: YearRow, entries: { churchId: string; amount: number }[]) => {
    const last = new Map(entries.map((e) => [e.churchId, e.amount]));
    const ids = [...last.keys()];
    if (ids.length === 0) return { created: 0, changed: 0 };
    const [{ data: churches }, { data: have }] = await Promise.all([
        supabase.from('churches').select('id').in('id', ids),
        supabase.from('church_dues').select('*').eq('duesYearId', y.id).in('churchId', ids),
    ]);
    if ((churches ?? []).length !== ids.length) throw new AppError('One of the churches no longer exists.', 400);
    const existing = new Map(((have ?? []) as DuesRow[]).map((r) => [r.churchId, r]));
    const fresh = ids.filter((i) => !existing.has(i));
    if (fresh.length > 0) {
        const { error } = await supabase.from('church_dues').insert(
            fresh.map((churchId) => ({
                duesYearId: y.id,
                churchId,
                amountDue: last.get(churchId),
                amountPaid: 0,
                paymentStatus: duesStatus(last.get(churchId)!, 0),
                paidAt: null,
                createdAt: new Date().toISOString(),
            })),
        );
        if (error) throw new AppError('Could not save the amounts. Please try again.', 500);
    }
    let changed = 0;
    for (const [churchId, row] of existing) {
        const amount = last.get(churchId)!;
        if (Number(row.amountDue) === amount) continue;
        const status = duesStatus(amount, Number(row.amountPaid));
        await supabase
            .from('church_dues')
            .update({
                amountDue: amount,
                paymentStatus: status,
                paidAt: status === 'PAID' ? (row.paidAt ?? new Date().toISOString()) : null,
            })
            .eq('id', row.id);
        changed++;
    }
    return { created: fresh.length, changed };
};

const ownChurch = (req: Request): string => {
    if (!req.user.churchId) throw new AppError('Your account is not linked to a church.', 403);
    return req.user.churchId;
};

/** Association: every year with totals. Church admin: their own church's dues, year by year. */
export const listDues = catchAsync(async (req: Request, res: Response) => {
    const { data: years } = await supabase.from('dues_years').select('*').order('year', { ascending: false });
    const { data: allChurches } = isAssociationLevel(req.user.role)
        ? await supabase.from('churches').select('id')
        : { data: [] };
    const churchCount = (allChurches ?? []).length;
    const ids = (years ?? []).map((y) => y.id);
    let q = supabase
        .from('church_dues')
        .select('*')
        .in('duesYearId', ids.length ? ids : ['none']);
    if (!isAssociationLevel(req.user.role)) q = q.eq('churchId', ownChurch(req));
    const { data: rows } = ids.length ? await q : { data: [] };
    const list = (years ?? []).map((y) => {
        const mine = ((rows ?? []) as DuesRow[]).filter((r) => r.duesYearId === y.id);
        return isAssociationLevel(req.user.role)
            ? { ...y, totals: { ...duesTotals(mine), notSet: Math.max(churchCount - mine.length, 0) } }
            : { ...y, myDues: mine[0] ?? null };
    });
    res.json({ status: 'success', results: list.length, data: { years: list } });
});

export const createDuesYear = catchAsync(async (req: Request, res: Response) => {
    const { data: exists } = await supabase.from('dues_years').select('id').eq('year', req.body.year);
    if ((exists ?? []).length > 0) throw new AppError(`Dues for ${req.body.year} are already set up.`, 409);
    const { data: y, error } = await supabase
        .from('dues_years')
        .insert({
            year: req.body.year,
            amount: 0, // there is no standard amount: the admin sets each church's own

            dueDate: req.body.dueDate ?? null,
            note: req.body.note ?? null,
            createdBy: req.user.id,
            createdAt: new Date().toISOString(),
        })
        .select()
        .single();
    if (error || !y) throw new AppError('Could not set up the dues. Please try again.', 500);
    const done = await applyAmounts(y as YearRow, req.body.amounts);
    await logAudit({
        userId: req.user.id,
        action: 'DUES_YEAR_CREATE',
        resource: 'dues',
        resourceId: y.id,
        details: { year: y.year, churchesSet: done.created },
        req,
    });
    res.status(201).json({ status: 'success', data: { year: y } });
});

/** One year: association sees every church; a church admin sees only their own row with its payments. */
export const getDuesYear = catchAsync(async (req: Request, res: Response) => {
    const y = await getYear(String(req.params.id));
    if (isAssociationLevel(req.user.role)) {
        const [{ data: rows }, { data: churches }] = await Promise.all([
            supabase.from('church_dues').select('*').eq('duesYearId', y.id),
            supabase.from('churches').select('id, name'),
        ]);
        const byChurch = new Map(((rows ?? []) as DuesRow[]).map((r) => [r.churchId, r]));
        // When each church last paid, so the association can see the date and time money came in
        const rowIds = ((rows ?? []) as DuesRow[]).map((r) => r.id);
        const { data: paid } = rowIds.length
            ? await supabase.from('dues_payments').select('churchDuesId, createdAt').in('churchDuesId', rowIds)
            : { data: [] as { churchDuesId: string; createdAt: string }[] };
        const lastPaid = new Map<string, string>();
        for (const p of paid ?? []) {
            const prev = lastPaid.get(p.churchDuesId);
            if (!prev || p.createdAt > prev) lastPaid.set(p.churchDuesId, p.createdAt);
        }
        // Every church is listed. One with no amount yet comes back with amountDue null, so the admin can set it.
        const list = (churches ?? [])
            .map((c) => {
                const r = byChurch.get(c.id);
                return r
                    ? { ...r, churchName: c.name, lastPaymentAt: lastPaid.get(r.id) ?? null }
                    : {
                          id: null,
                          churchId: c.id,
                          churchName: c.name,
                          amountDue: null,
                          amountPaid: 0,
                          paymentStatus: null,
                      };
            })
            .sort((a, b) => a.churchName.localeCompare(b.churchName));
        const set = list.filter((r) => r.id !== null) as (DuesRow & { churchName: string })[];
        res.json({
            status: 'success',
            data: { year: y, totals: { ...duesTotals(set), notSet: list.length - set.length }, churches: list },
        });
        return;
    }
    const { data: row } = await supabase
        .from('church_dues')
        .select('*')
        .eq('duesYearId', y.id)
        .eq('churchId', ownChurch(req))
        .maybeSingle();
    if (!row) {
        // The association has not given this church an amount for the year yet.
        res.json({ status: 'success', data: { year: y, myDues: null, payments: [] } });
        return;
    }
    const { data: payments } = await supabase
        .from('dues_payments')
        .select('id, amount, note, createdAt')
        .eq('churchDuesId', row.id)
        .order('createdAt', { ascending: true });
    res.json({ status: 'success', data: { year: y, myDues: row, payments: payments ?? [] } });
});

/** The association sets or changes the amounts for any number of churches in one go. */
export const setAmounts = catchAsync(async (req: Request, res: Response) => {
    const y = await getYear(String(req.params.id));
    const done = await applyAmounts(y, req.body.amounts);
    await logAudit({
        userId: req.user.id,
        action: 'DUES_AMOUNTS_SET',
        resource: 'dues',
        resourceId: y.id,
        details: { year: y.year, ...done },
        req,
    });
    res.json({ status: 'success', data: done });
});

/** The association writes off or lowers what one church owes . */
export const adjustDues = catchAsync(async (req: Request, res: Response) => {
    const { data: row } = await supabase.from('church_dues').select('*').eq('id', String(req.params.rowId)).single();
    if (!row) throw new AppError('Not found', 404);
    const status = duesStatus(req.body.amountDue, Number(row.amountPaid));
    await supabase
        .from('church_dues')
        .update({
            amountDue: req.body.amountDue,
            paymentStatus: status,
            paidAt: status === 'PAID' ? (row.paidAt ?? new Date().toISOString()) : null,
        })
        .eq('id', row.id);
    await logAudit({
        userId: req.user.id,
        action: 'DUES_ADJUST',
        resource: 'dues',
        resourceId: row.id,
        details: { from: row.amountDue, to: req.body.amountDue },
        req,
    });
    res.json({ status: 'success', data: { paymentStatus: status } });
});

/** PATCH /dues/rows/:rowId/allow-exams — the association lets a part-paid church's members sit exams this year (or takes that back). */
export const allowExams = catchAsync(async (req: Request, res: Response) => {
    if (!isAssociationLevel(req.user.role)) throw new AppError('Only the association can allow exams.', 403);
    const { data: row } = await supabase.from('church_dues').select('*').eq('id', String(req.params.rowId)).single();
    if (!row) throw new AppError('Not found', 404);
    const allow: boolean = req.body.allow;
    if (allow && !isPartPaid(Number(row.amountDue), Number(row.amountPaid))) {
        throw new AppError(
            Number(row.amountPaid) >= Number(row.amountDue)
                ? 'The dues are fully paid, so no permission is needed.'
                : 'Nothing has been paid yet. Only part-paid dues can be allowed.',
            409,
        );
    }
    const { error } = await supabase
        .from('church_dues')
        .update(
            allow
                ? { examsAllowedBy: req.user.id, examsAllowedAt: new Date().toISOString() }
                : { examsAllowedBy: null, examsAllowedAt: null },
        )
        .eq('id', row.id);
    if (error) throw new AppError('Could not change the permission.', 500);
    await logAudit({
        userId: req.user.id,
        action: allow ? 'DUES_ALLOW_EXAMS' : 'DUES_ALLOW_EXAMS_WITHDRAW',
        resource: 'dues',
        resourceId: row.id,
        details: { paid: Number(row.amountPaid), due: Number(row.amountDue) },
        req,
    });
    res.json({ status: 'success', data: { allowed: allow } });
});

export const recordDuesPayment = catchAsync(async (req: Request, res: Response) => {
    const { data: row } = await supabase.from('church_dues').select('*').eq('id', String(req.params.rowId)).single();
    if (!row) throw new AppError('Not found', 404);
    const { error } = await supabase.from('dues_payments').insert({
        churchDuesId: row.id,
        amount: req.body.amount,
        note: req.body.note ?? null,
        recordedBy: req.user.id,
        createdAt: new Date().toISOString(),
    });
    if (error) throw new AppError('Could not record the payment.', 500);
    const total = Number(row.amountPaid) + req.body.amount;
    const status = duesStatus(Number(row.amountDue), total);
    await supabase
        .from('church_dues')
        .update({
            amountPaid: total,
            paymentStatus: status,
            paidAt: status === 'PAID' ? new Date().toISOString() : null,
        })
        .eq('id', row.id);
    await logAudit({
        userId: req.user.id,
        action: 'DUES_PAYMENT',
        resource: 'dues',
        resourceId: row.id,
        details: { amount: req.body.amount, total, status },
        req,
    });
    res.json({ status: 'success', data: { amountPaid: total, paymentStatus: status } });
});

/** A church's payment history, for the association (church admins get theirs inside getDuesYear). */
export const listDuesPayments = catchAsync(async (req: Request, res: Response) => {
    const { data } = await supabase
        .from('dues_payments')
        .select('id, amount, note, createdAt')
        .eq('churchDuesId', String(req.params.rowId))
        .order('createdAt', { ascending: true });
    res.json({ status: 'success', data: { payments: data ?? [] } });
});
