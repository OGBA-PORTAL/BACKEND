import { supabase } from '../config/supabase.js';
import { AppError } from '../utils/AppError.js';

/**
 * Marks the exam fees an online payment was for as paid. Called once, by the payment settling (see onlinePayment.service).
 * Fees that were already paid some other way are left alone and reported as 'partial' so the extra money is refunded.
 */
export async function applyExamFees(
    paymentId: string,
    payerId: string | null,
    feeIds: string[],
): Promise<'applied' | 'nothing-owed' | 'partial'> {
    if (feeIds.length === 0) return 'nothing-owed';
    const { data: done, error } = await supabase
        .from('exam_fees')
        .update({
            status: 'PAID',
            paymentId,
            paidMethod: 'ONLINE',
            recordedBy: payerId,
            paidAt: new Date().toISOString(),
        })
        .in('id', feeIds)
        .eq('status', 'PENDING')
        .select('id');
    if (error) throw new AppError('Could not record the exam fee payment.', 500);
    const n = (done ?? []).length;
    if (n === 0) return 'nothing-owed';
    return n < feeIds.length ? 'partial' : 'applied';
}
