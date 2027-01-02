import { Request } from 'express';
import { env } from '../config/env.js';
import { supabase } from '../config/supabase.js';
import { duesStatus } from '../domain/dues.js';
import {
    amountOwed,
    checkoutProblem,
    Instalment,
    instalmentAmount,
    OnlinePurpose,
    toDecimalString,
} from '../domain/onlinePayment.js';
import { FEE_RULES, isPayMethod, payerFee, PayMethod } from '../domain/gatewayFees.js';
import { isPaid, paymentStatusAfter } from '../domain/programmes.js';
import { isAssociationLevel } from '../domain/roles.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from '../utils/auditLogger.js';
import { BachsEvent, createCheckout, getCheckout, onlinePaymentsEnabled } from './bachs.service.js';
import { applyExamFees } from './examFeeLedger.js';
import { applyOrgExam } from './orgExam.service.js';
import { announcePayment } from './paymentNotices.js';
import { getProgramme, loadMembers } from './programmeAccess.js';

interface Payment {
    id: string;
    purpose: OnlinePurpose;
    targetId: string;
    programmeId: string | null;
    churchId: string | null;
    payerId: string | null;
    amount: number;
    currency: string;
    status: 'PENDING' | 'PAID' | 'EXPIRED' | 'REVIEW';
    checkoutId: string | null;
    items?: string[] | null;
    itemAmounts?: Record<string, number> | null;
    organisationId?: string | null;
    orgAmount?: number | null;
    /** The gateway charge the payer added on top of `amount` (0 on payments made before that was introduced). */
    payerFee?: number | string | null;
    [key: string]: unknown;
}

interface Target {
    /** What is still owed. */
    amount: number;
    /** The full amount due and what is already paid, so an instalment can be worked out. */
    due: number;
    paid: number;
    churchId: string | null;
    programmeId: string | null;
    label: string;
}

const forbid = (m = 'You cannot pay for this.') => new AppError(m, 403);

/** Works out how much is still owed on a thing and checks the caller may pay it. The amount is never taken from the client. */
async function resolveTarget(req: Request, purpose: OnlinePurpose, targetId: string): Promise<Target> {
    const user = req.user;
    if (purpose === 'DUES') {
        const { data: row } = await supabase.from('church_dues').select('*').eq('id', targetId).single();
        if (!row) throw new AppError('Dues not found', 404);
        if (!isAssociationLevel(user.role) && (user.role !== 'CHURCH_ADMIN' || user.churchId !== row.churchId)) {
            throw forbid('Only your church admin can pay your church’s dues.');
        }
        const { data: year } = await supabase.from('dues_years').select('year').eq('id', row.duesYearId).single();
        return {
            amount: amountOwed(Number(row.amountDue), Number(row.amountPaid)),
            due: Number(row.amountDue),
            paid: Number(row.amountPaid),
            churchId: row.churchId,
            programmeId: null,
            label: `Annual dues ${year?.year ?? ''}`.trim(),
        };
    }

    if (purpose === 'REGISTRATION') {
        const { data: reg } = await supabase.from('programme_registrations').select('*').eq('id', targetId).single();
        if (!reg) throw new AppError('Registration not found', 404);
        const p = await getProgramme(reg.programmeId);
        if (p.entryMode === 'TEAM') throw new AppError('This event is paid for per team, not per member.', 400);
        if (!isPaid(p)) throw new AppError('This programme is free.', 400);
        if (p.status === 'CANCELLED') throw new AppError('This programme has been cancelled.', 400);
        const [member] = await loadMembers([reg.userId]);
        const own = user.id === reg.userId;
        const church = user.role === 'CHURCH_ADMIN' && member?.churchId === user.churchId;
        if (!own && !church && !isAssociationLevel(user.role)) throw forbid();
        return {
            amount: amountOwed(Number(p.fee), Number(reg.amountPaid)),
            due: Number(p.fee),
            paid: Number(reg.amountPaid),
            churchId: member?.churchId ?? null,
            programmeId: p.id,
            label: `${p.title} fee`,
        };
    }

    const { data: team } = await supabase.from('programme_teams').select('*').eq('id', targetId).single();
    if (!team) throw new AppError('Team not found', 404);
    const p = await getProgramme(team.programmeId);
    if (!isPaid(p)) throw new AppError('This programme is free.', 400);
    if (p.status === 'CANCELLED') throw new AppError('This programme has been cancelled.', 400);
    if (!isAssociationLevel(user.role) && (user.role !== 'CHURCH_ADMIN' || user.churchId !== team.churchId)) {
        throw forbid('Only your church admin can pay for your church’s team.');
    }
    return {
        amount: amountOwed(Number(p.fee), Number(team.amountPaid)),
        due: Number(p.fee),
        paid: Number(team.amountPaid),
        churchId: team.churchId,
        programmeId: p.id,
        label: `${p.title} team fee`,
    };
}

export interface CheckoutRequest {
    purpose: OnlinePurpose;
    targetId: string;
    amount: number;
    churchId: string | null;
    programmeId: string | null;
    label: string;
    /** For a payment that covers several things (one id each), e.g. exam fees for a group of members. */
    items?: string[];
    /** What each item in `items` is charged (exam fee id -> amount), so settling applies exactly this. */
    itemAmounts?: Record<string, number>;
    /** The share the payer chose, kept for the record. */
    instalment?: Instalment;
    /** An organisation's exam: whose it is, our fee, and what the organisation is owed. Fixed here, at checkout. */
    organisationId?: string;
    platformFee?: number;
    orgAmount?: number;
}

/**
 * Records the payment, starts a Bachs checkout for it and returns where to send the payer. The payer adds the gateway's
 * charge on top of the price (`req.body.method` picks card or transfer; card, the dearer, when none is sent), so what
 * is credited stays exactly the price.
 */
export async function beginCheckout(req: Request, c: CheckoutRequest) {
    if (!onlinePaymentsEnabled())
        throw new AppError('Online payment is not set up yet. Please pay the association directly.', 503);
    const asked = (req.body as { method?: unknown } | undefined)?.method;
    const method: PayMethod = isPayMethod(asked) ? asked : 'CARD';
    const fee = payerFee(c.amount, method);
    const total = Math.round(c.amount * 100 + fee * 100) / 100;
    const id = crypto.randomUUID();
    const { error: insertError } = await supabase.from('online_payments').insert({
        id,
        purpose: c.purpose,
        targetId: c.targetId,
        programmeId: c.programmeId,
        churchId: c.churchId,
        payerId: req.user.id,
        amount: c.amount,
        payerFee: fee,
        payMethod: method,
        currency: env.BACHS_CURRENCY,
        items: c.items ?? null,
        itemAmounts: c.itemAmounts ?? null,
        instalment: c.instalment ?? 'FULL',
        organisationId: c.organisationId ?? null,
        platformFee: c.platformFee ?? null,
        orgAmount: c.orgAmount ?? null,
        idempotencyKey: `ogba-checkout-${id}`, // saved before the call, so a retry reuses it
        status: 'PENDING',
        createdAt: new Date().toISOString(),
    });
    if (insertError) throw new AppError('Could not start the payment. Please try again.', 500);

    const checkout = await createCheckout({
        reference: id,
        amount: toDecimalString(total),
        currency: env.BACHS_CURRENCY,
        idempotencyKey: `ogba-checkout-${id}`,
        metadata: { purpose: c.purpose, targetId: c.targetId, label: c.label },
        paymentMethod: FEE_RULES[method].corridor,
    });
    await supabase
        .from('online_payments')
        .update({ checkoutId: checkout.checkout_id, checkoutUrl: checkout.checkout_url })
        .eq('id', id);
    await logAudit({
        userId: req.user.id,
        action: 'ONLINE_PAYMENT_START',
        resource: 'payments',
        resourceId: id,
        details: { purpose: c.purpose, targetId: c.targetId, amount: c.amount, fee, method, items: c.items?.length },
        req,
    });
    return {
        reference: id,
        checkoutUrl: checkout.checkout_url,
        amount: c.amount,
        fee,
        total,
        currency: env.BACHS_CURRENCY,
    };
}

/** Starts a Bachs checkout for an instalment (the full balance by default) of one due, registration or team. */
export async function startPayment(
    req: Request,
    purpose: OnlinePurpose,
    targetId: string,
    instalment: Instalment = 'FULL',
) {
    if (!onlinePaymentsEnabled())
        throw new AppError('Online payment is not set up yet. Please pay the association directly.', 503);
    if (purpose === 'EXAM_FEES' || purpose === 'ORG_EXAM')
        throw new AppError('This is paid from the exam itself.', 400);
    const t = await resolveTarget(req, purpose, targetId);
    if (t.amount <= 0) throw new AppError('Nothing is owed here. It is already paid.', 400);
    const amount = instalmentAmount(t.due, t.paid, instalment);
    return beginCheckout(req, {
        purpose,
        targetId,
        amount,
        churchId: t.churchId,
        programmeId: t.programmeId,
        label: instalment === 'FULL' ? t.label : `${t.label} (part payment)`,
        instalment,
    });
}

/** The same ledger entries the manual "record payment" screens make, attributed to the payer. */
async function applyToLedger(pay: Payment): Promise<'applied' | 'nothing-owed' | 'partial'> {
    const amount = Number(pay.amount);
    const now = new Date().toISOString();

    if (pay.purpose === 'ORG_EXAM') return applyOrgExam(pay);

    if (pay.purpose === 'DUES') {
        const { data: row } = await supabase.from('church_dues').select('*').eq('id', pay.targetId).single();
        if (!row) throw new AppError('Dues row missing', 500);
        if (amountOwed(Number(row.amountDue), Number(row.amountPaid)) <= 0) return 'nothing-owed';
        const { error } = await supabase.from('dues_payments').insert({
            churchDuesId: row.id,
            amount,
            note: `Online payment ${pay.id}`,
            recordedBy: pay.payerId,
            createdAt: now,
        });
        if (error) throw new AppError('Could not record the dues payment.', 500);
        const total = Number(row.amountPaid) + amount;
        const status = duesStatus(Number(row.amountDue), total);
        await supabase
            .from('church_dues')
            .update({ amountPaid: total, paymentStatus: status, paidAt: status === 'PAID' ? now : null })
            .eq('id', row.id);
        return 'applied';
    }

    if (pay.purpose === 'REGISTRATION') {
        const { data: reg } = await supabase
            .from('programme_registrations')
            .select('*')
            .eq('id', pay.targetId)
            .single();
        if (!reg) throw new AppError('Registration missing', 500);
        const p = await getProgramme(reg.programmeId);
        if (amountOwed(Number(p.fee), Number(reg.amountPaid)) <= 0) return 'nothing-owed';
        const total = Number(reg.amountPaid) + amount;
        const status = paymentStatusAfter(Number(p.fee), total);
        const { error } = await supabase
            .from('programme_registrations')
            .update({
                amountPaid: total,
                paymentStatus: status,
                paidAt: status === 'PAID' ? now : null,
                paymentNote: `Online payment ${pay.id}`,
                paymentRecordedBy: pay.payerId,
            })
            .eq('id', reg.id);
        if (error) throw new AppError('Could not record the payment.', 500);
        return 'applied';
    }

    if (pay.purpose === 'EXAM_FEES') return applyExamFees(pay.id, pay.payerId, pay.items ?? [], pay.itemAmounts);

    const { data: team } = await supabase.from('programme_teams').select('*').eq('id', pay.targetId).single();
    if (!team) throw new AppError('Team missing', 500);
    const p = await getProgramme(team.programmeId);
    if (amountOwed(Number(p.fee), Number(team.amountPaid)) <= 0) return 'nothing-owed';
    const total = Number(team.amountPaid) + amount;
    const status = paymentStatusAfter(Number(p.fee), total);
    const paidAt = status === 'PAID' ? now : null;
    const { error } = await supabase
        .from('programme_teams')
        .update({
            amountPaid: total,
            paymentStatus: status,
            paidAt,
            paymentNote: `Online payment ${pay.id}`,
            paymentRecordedBy: pay.payerId,
        })
        .eq('id', team.id);
    if (error) throw new AppError('Could not record the payment.', 500);
    await supabase.from('programme_registrations').update({ paymentStatus: status, paidAt }).eq('teamId', team.id);
    return 'applied';
}

/**
 * Settles one of our payments from a verified Bachs event. Safe to run twice: only the call that moves the row out of
 * PENDING/EXPIRED applies money. If applying fails the claim is released and the error propagates, so Bachs redelivers.
 */
async function settle(pay: Payment, checkoutId: string, chargeId: string | null | undefined) {
    if (pay.status === 'PAID' || pay.status === 'REVIEW') return;

    // Never trust the event body: ask Bachs what the checkout actually is
    const checkout = await getCheckout(checkoutId);
    if (checkout.status !== 'completed') {
        throw new AppError('Checkout not completed yet', 503); // a 5xx makes Bachs deliver the event again
    }
    // the checkout total is the price plus the charge the payer added
    const problem = checkoutProblem(
        { ...pay, amount: Math.round(Number(pay.amount) * 100 + Number(pay.payerFee ?? 0) * 100) / 100 },
        checkout,
    );
    if (problem) {
        await supabase.from('online_payments').update({ status: 'REVIEW', reviewReason: problem }).eq('id', pay.id);
        logger.error({ paymentId: pay.id, problem }, 'online payment needs review');
        return;
    }

    const { data: claimed } = await supabase
        .from('online_payments')
        .update({ status: 'PAID', paidAt: new Date().toISOString(), chargeId: chargeId ?? null })
        .eq('id', pay.id)
        .in('status', ['PENDING', 'EXPIRED'])
        .select('id');
    if (!claimed || claimed.length === 0) return; // another delivery got there first

    try {
        const result = await applyToLedger(pay);
        if (result === 'applied') await announcePayment(pay);
        if (result !== 'applied') {
            await supabase
                .from('online_payments')
                .update({
                    status: 'REVIEW',
                    reviewReason:
                        result === 'partial'
                            ? 'Some of the fees paid for were already paid. Refund the difference.'
                            : 'Paid after the balance was already cleared. Refund this payment.',
                })
                .eq('id', pay.id);
            logger.warn({ paymentId: pay.id, result }, 'online payment applied with nothing or only part owed');
        }
    } catch (err) {
        await supabase.from('online_payments').update({ status: 'PENDING', paidAt: null }).eq('id', pay.id);
        throw err;
    }
}

/** Handles one verified event. Unknown or unrelated events are accepted and ignored. */
export async function handleEvent(event: BachsEvent): Promise<void> {
    const { data: seen } = await supabase.from('payment_events').select('id').eq('id', event.id);
    if ((seen ?? []).length > 0) return;

    const reference = event.data.reference;
    const checkoutId = event.data.checkout_id;
    const relevant = ['checkout.completed', 'collection.succeeded', 'checkout.expired'];

    if (relevant.includes(event.type) && reference) {
        const { data: pay } = await supabase.from('online_payments').select('*').eq('id', reference).maybeSingle();
        if (pay && checkoutId) {
            if (event.type === 'checkout.expired') {
                await supabase
                    .from('online_payments')
                    .update({ status: 'EXPIRED' })
                    .eq('id', pay.id)
                    .eq('status', 'PENDING');
            } else {
                await settle(pay as Payment, checkoutId, event.data.charge_id ?? event.data.charge?.id);
            }
        }
    }
    await supabase
        .from('payment_events')
        .insert({ id: event.id, type: event.type, receivedAt: new Date().toISOString() });
}

/** What the "payment complete" page shows. It reads our record only: coming back from Bachs never marks anything paid. */
export async function paymentStatus(req: Request, checkoutId: string) {
    const { data: pay } = await supabase
        .from('online_payments')
        .select('id, purpose, status, amount, payerFee, currency, payerId, churchId, paidAt')
        .eq('checkoutId', checkoutId)
        .maybeSingle();
    if (!pay) throw new AppError('Payment not found', 404);
    const mine = pay.payerId === req.user.id;
    const church = req.user.role === 'CHURCH_ADMIN' && pay.churchId === req.user.churchId;
    if (!mine && !church && !isAssociationLevel(req.user.role)) throw forbid();
    return {
        id: pay.id,
        status: pay.status,
        purpose: pay.purpose,
        amount: Number(pay.amount),
        fee: Number(pay.payerFee ?? 0),
        currency: pay.currency,
    };
}
