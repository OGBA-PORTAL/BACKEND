import { supabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';

import { amountOwed } from '../domain/onlinePayment.js';

/**
 * Adds what an online payment charged to each exam fee it was for. Called once, by the payment settling (see
 * onlinePayment.service). A fee becomes PAID when its payments cover its price. A fee that was already settled some
 * other way, or that this payment would overpay, is left alone and reported as 'partial' so the extra is refunded.
 * `charged` is what each fee was billed (saved at checkout); a payment made before part payments existed has none, and
 * pays the whole fee.
 */
export async function applyExamFees(
    paymentId: string,
    payerId: string | null,
    feeIds: string[],
    charged?: Record<string, number> | null,
): Promise<'applied' | 'nothing-owed' | 'partial'> {
    if (feeIds.length === 0) return 'nothing-owed';
    const { data: rows, error } = await supabase
        .from('exam_fees')
        .select('id, amount, amountPaid, status')
        .in('id', feeIds);
    if (error) throw new AppError('Could not record the exam fee payment.', 500);
    const now = new Date().toISOString();
    let applied = 0;
    for (const f of rows ?? []) {
        if (f.status !== 'PENDING') continue;
        const owed = amountOwed(Number(f.amount), Number(f.amountPaid));
        const add = charged?.[f.id] ?? owed;
        if (add <= 0 || add > owed) continue; // already paid, or this would overpay: leave it for the refund
        const total = Math.round((Number(f.amountPaid) + add) * 100) / 100;
        const done = total >= Number(f.amount);
        const { data: won, error: upErr } = await supabase
            .from('exam_fees')
            .update(
                done
                    ? {
                          amountPaid: total,
                          status: 'PAID',
                          paymentId,
                          paidMethod: 'ONLINE',
                          recordedBy: payerId,
                          paidAt: now,
                      }
                    : { amountPaid: total, paymentId },
            )
            .eq('id', f.id)
            .eq('status', 'PENDING')
            .eq('amountPaid', f.amountPaid) // another payment landed first: do not add on top of a stale total
            .select('id');
        if (upErr) throw new AppError('Could not record the exam fee payment.', 500);
        if ((won ?? []).length > 0) applied += 1;
    }
    if (applied === 0) return 'nothing-owed';
    return applied < feeIds.length ? 'partial' : 'applied';
}
