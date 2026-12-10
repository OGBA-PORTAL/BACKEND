import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { duesStatus, duesTotals, DuesStatus } from '../domain/dues.js';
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

/** Churches created after the year was set up still owe it: add any missing rows at the year's standard amount. */
const ensureRows = async (y: YearRow) => {
    const [{ data: churches }, { data: have }] = await Promise.all([
        supabase.from('churches').select('id'),
        supabase.from('church_dues').select('churchId').eq('duesYearId', y.id),
    ]);
    const owned = new Set((have ?? []).map((r) => r.churchId));
    const missing = (churches ?? []).filter((c) => !owned.has(c.id));
    if (missing.length > 0) {
        await supabase.from('church_dues').insert(
            missing.map((c) => ({
                duesYearId: y.id,
                churchId: c.id,
                amountDue: y.amount,
                amountPaid: 0,
                paymentStatus: duesStatus(Number(y.amount), 0),
                createdAt: new Date().toISOString(),
            })),
        );
    }
};

const ownChurch = (req: Request): string => {
    if (!req.user.churchId) throw new AppError('Your account is not linked to a church.', 403);
    return req.user.churchId;
};

/** Association: every year with totals. Church admin: their own church's dues, year by year. */
export const listDues = catchAsync(async (req: Request, res: Response) => {
    const { data: years } = await supabase.from('dues_years').select('*').order('year', { ascending: false });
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
            ? { ...y, totals: duesTotals(mine) }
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
            amount: req.body.amount,
            dueDate: req.body.dueDate ?? null,
            note: req.body.note ?? null,
            createdBy: req.user.id,
            createdAt: new Date().toISOString(),
        })
        .select()
        .single();
    if (error || !y) throw new AppError('Could not set up the dues. Please try again.', 500);
    await ensureRows(y as YearRow);
    await logAudit({
        userId: req.user.id,
        action: 'DUES_YEAR_CREATE',
        resource: 'dues',
        resourceId: y.id,
        details: { year: y.year, amount: y.amount },
        req,
    });
    res.status(201).json({ status: 'success', data: { year: y } });
});

/** One year: association sees every church; a church admin sees only their own row with its payments. */
export const getDuesYear = catchAsync(async (req: Request, res: Response) => {
    const y = await getYear(String(req.params.id));
    if (isAssociationLevel(req.user.role)) {
        await ensureRows(y);
        const [{ data: rows }, { data: churches }] = await Promise.all([
            supabase.from('church_dues').select('*').eq('duesYearId', y.id),
            supabase.from('churches').select('id, name'),
        ]);
        const list = ((rows ?? []) as DuesRow[])
            .map((r) => ({ ...r, churchName: (churches ?? []).find((c) => c.id === r.churchId)?.name ?? '' }))
            .sort((a, b) => a.churchName.localeCompare(b.churchName));
        res.json({ status: 'success', data: { year: y, totals: duesTotals(list), churches: list } });
        return;
    }
    await ensureRows(y);
    const { data: row } = await supabase
        .from('church_dues')
        .select('*')
        .eq('duesYearId', y.id)
        .eq('churchId', ownChurch(req))
        .single();
    if (!row) throw new AppError('Dues not found', 404);
    const { data: payments } = await supabase
        .from('dues_payments')
        .select('id, amount, note, createdAt')
        .eq('churchDuesId', row.id)
        .order('createdAt', { ascending: true });
    res.json({ status: 'success', data: { year: y, myDues: row, payments: payments ?? [] } });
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
