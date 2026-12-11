import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { ratesProblem } from '../domain/examFees.js';
import { isAssociationLevel } from '../domain/roles.js';
import {
    allowExamFor,
    feeStatuses,
    listFees,
    listPaidFees,
    loadRates,
    recordExamFees,
    startExamFeePayment,
    updateRate,
} from '../services/examFee.service.js';
import { AppError } from '../utils/AppError.js';
import { catchAsync } from '../utils/catchAsync.js';

/** GET /exam-fees — one church's members and what each owes for their next exam. */
export const list = catchAsync(async (req: Request, res: Response) => {
    const q = req.query as { page?: string; pageSize?: string; search?: string; churchId?: string };
    const data = await listFees(req.user, {
        page: q.page ? Number(q.page) : undefined,
        pageSize: q.pageSize ? Number(q.pageSize) : undefined,
        search: q.search,
        churchId: q.churchId,
    });
    res.json({ status: 'success', data });
});

/** GET /exam-fees/paid — everyone who has paid an exam fee for one church. */
export const paid = catchAsync(async (req: Request, res: Response) => {
    const q = req.query as { page?: string; pageSize?: string; search?: string; churchId?: string };
    const data = await listPaidFees(req.user, {
        page: q.page ? Number(q.page) : undefined,
        pageSize: q.pageSize ? Number(q.pageSize) : undefined,
        search: q.search,
        churchId: q.churchId,
    });
    res.json({ status: 'success', data });
});

/** GET /exam-fees/status?ids=a,b — paid/unpaid tag for the members on screen. */
export const statuses = catchAsync(async (req: Request, res: Response) => {
    const ids = String(req.query.ids ?? '')
        .split(',')
        .filter(Boolean)
        .slice(0, 100);
    res.json({ status: 'success', data: { statuses: await feeStatuses(req.user, ids) } });
});

/** POST /exam-fees/pay — one checkout for the chosen members. */
export const pay = catchAsync(async (req: Request, res: Response) => {
    const result = await startExamFeePayment(req, req.body.userIds, req.body.instalment);
    res.status(201).json({ status: 'success', data: result });
});

/** POST /exam-fees/record — the association records cash or a transfer. */
export const record = catchAsync(async (req: Request, res: Response) => {
    if (!isAssociationLevel(req.user.role)) throw new AppError('Only the association records payments.', 403);
    res.json({ status: 'success', data: await recordExamFees(req, req.body.userIds) });
});

export const rates = catchAsync(async (_req: Request, res: Response) => {
    res.json({ status: 'success', data: { rates: await loadRates() } });
});

export const changeRate = catchAsync(async (req: Request, res: Response) => {
    if (req.user.role !== 'SYSTEM_ADMIN') throw new AppError('Only the system admin changes exam fees.', 403);
    const { data: current } = await supabase.from('exam_fee_rates').select('*');
    const target = (current ?? []).find((r) => r.id === String(req.params.id));
    if (!target) throw new AppError('Fee not found', 404);
    const problem = ratesProblem(
        (current ?? []).map((r) => (r.id === target.id ? { ...r, amount: req.body.amount } : r)),
    );
    if (problem) throw new AppError(problem, 400);
    res.json({ status: 'success', data: { rate: await updateRate(req, target.id, req.body.amount) } });
});

/** PATCH /exam-fees/:userId/allow — the association lets a part-paid member sit (or withdraws it). */
export const allow = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: await allowExamFor(req, String(req.params.userId), req.body.allow) });
});
