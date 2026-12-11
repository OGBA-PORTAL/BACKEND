import { Request, Response } from 'express';
import { supabase } from '../config/supabase.js';
import { OnlinePurpose } from '../domain/onlinePayment.js';
import { verifyWebhook } from '../services/bachs.service.js';
import { handleEvent, paymentStatus, startPayment } from '../services/onlinePayment.service.js';
import { listMyPayments, receiptFor } from '../services/receipt.service.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { catchAsync } from '../utils/catchAsync.js';

/** POST /payments/{dues|registrations|teams}/:id — start paying what is owed; returns the Bachs checkout address. */
export const startFor = (purpose: OnlinePurpose) =>
    catchAsync(async (req: Request, res: Response) => {
        const result = await startPayment(req, purpose, String(req.params.id), req.body?.instalment ?? 'FULL');
        res.status(201).json({ status: 'success', data: result });
    });

/** GET /payments/status?checkoutId= — the state of our record, for the "payment complete" page. */
export const getStatus = catchAsync(async (req: Request, res: Response) => {
    const data = await paymentStatus(req, String(req.query.checkoutId));
    res.json({ status: 'success', data });
});

/** GET /payments/mine — paid payments I made (or, for a church admin, my church's), newest first. */
export const listMine = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: { payments: await listMyPayments(req.user) } });
});

/** GET /payments/:id/receipt — everything the printed receipt shows. */
export const getReceipt = catchAsync(async (req: Request, res: Response) => {
    res.json({ status: 'success', data: await receiptFor(req.user, String(req.params.id)) });
});

/**
 * GET /payments/review — payments where money arrived but could not be applied automatically (association only).
 * ?resolved=1 lists the ones already closed out.
 */
export const listForReview = catchAsync(async (req: Request, res: Response) => {
    const resolved = req.query.resolved === '1';
    const { data: all } = await supabase
        .from('online_payments')
        .select(
            'id, purpose, amount, currency, churchId, payerId, paidAt, createdAt, reviewReason, checkoutId, chargeId, resolvedAt, resolution',
        )
        .eq('status', 'REVIEW')
        .order('createdAt', { ascending: false })
        .limit(500);
    const rows = (all ?? []).filter((r) => (resolved ? r.resolvedAt : !r.resolvedAt));
    const payerIds = [...new Set(rows.map((r) => r.payerId).filter(Boolean))] as string[];
    const churchIds = [...new Set(rows.map((r) => r.churchId).filter(Boolean))] as string[];
    const [{ data: payers }, { data: churches }] = await Promise.all([
        payerIds.length
            ? supabase.from('users').select('id, firstName, lastName, raNumber').in('id', payerIds)
            : { data: [] },
        churchIds.length ? supabase.from('churches').select('id, name').in('id', churchIds) : { data: [] },
    ]);
    const payments = rows.map((r) => {
        const p = (payers ?? []).find((x) => x.id === r.payerId);
        return {
            ...r,
            amount: Number(r.amount),
            payerName: p ? `${p.firstName} ${p.lastName} (${p.raNumber})` : null,
            churchName: (churches ?? []).find((c) => c.id === r.churchId)?.name ?? null,
        };
    });
    res.json({ status: 'success', results: payments.length, data: { payments } });
});

/** POST /payments/:id/resolve — the association closes out a held payment, saying what was done about it. */
export const resolveReview = catchAsync(async (req: Request, res: Response) => {
    const { data: done } = await supabase
        .from('online_payments')
        .update({ resolvedAt: new Date().toISOString(), resolvedBy: req.user.id, resolution: req.body.note })
        .eq('id', String(req.params.id))
        .eq('status', 'REVIEW')
        .is('resolvedAt', null)
        .select('id');
    if (!done || done.length === 0) throw new AppError('This payment is not waiting for review.', 404);
    await logAudit({
        userId: req.user.id,
        action: 'PAYMENT_REVIEW_RESOLVE',
        resource: 'online_payments',
        resourceId: String(req.params.id),
        details: { note: req.body.note },
        req,
    });
    res.json({ status: 'success', data: { resolved: true } });
});

/**
 * POST /webhooks/bachs — mounted with express.raw so the signature is checked against the exact bytes Bachs sent.
 * 400 only for a bad signature; any failure of our own handling is a 5xx so Bachs sends the event again.
 */
export const bachsWebhook = catchAsync(async (req: Request, res: Response) => {
    const event = verifyWebhook(req.body as Buffer, req.headers);
    await handleEvent(event);
    res.status(200).json({ received: true });
});
