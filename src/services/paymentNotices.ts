import { supabase } from '../config/supabase.js';
import { logger } from '../lib/logger.js';
import { NotificationService } from './notification.service.js';

const naira = (n: number) => `₦${Number(n).toLocaleString('en-NG')}`;

interface Paid {
    id: string;
    purpose: string;
    payerId: string | null;
    amount: number;
    items?: string[] | null;
}

/** Tells the people involved that a payment has gone through. Never throws: a failed notice must not undo a payment. */
export async function announcePayment(pay: Paid): Promise<void> {
    try {
        const total = naira(Number(pay.amount));
        if (pay.purpose === 'EXAM_FEES') {
            const { data: fees } = await supabase
                .from('exam_fees')
                .select('userId, amount')
                .in('id', pay.items?.length ? pay.items : ['none']);
            const rows = fees ?? [];
            for (const f of rows) {
                if (f.userId === pay.payerId) continue; // told below, with the total
                await NotificationService.notifyUser({
                    userId: f.userId,
                    title: 'Exam fee paid',
                    message: `Your exam fee of ${naira(Number(f.amount))} has been paid. You can start your exam when it opens.`,
                    type: 'SUCCESS',
                });
            }
            if (pay.payerId) {
                const own = rows.some((f) => f.userId === pay.payerId);
                await NotificationService.notifyUser({
                    userId: pay.payerId,
                    title: 'Payment received',
                    message:
                        own && rows.length === 1
                            ? `Your exam fee of ${total} has been paid. You can start your exam when it opens.`
                            : `${rows.length} exam fee${rows.length === 1 ? '' : 's'} paid, ${total} in total. Your receipt is ready.`,
                    type: 'SUCCESS',
                });
            }
            return;
        }
        const what: Record<string, string> = {
            DUES: 'annual dues',
            REGISTRATION: 'programme fee',
            TEAM: 'team fee',
            ORG_EXAM: 'your exam',
        };
        if (pay.payerId) {
            await NotificationService.notifyUser({
                userId: pay.payerId,
                title: 'Payment received',
                message: `${total} for ${what[pay.purpose] ?? 'your payment'} has been received. Your receipt is ready.`,
                type: 'SUCCESS',
            });
        }
    } catch (err) {
        logger.error({ err, paymentId: pay.id }, 'could not send payment notices');
    }
}
