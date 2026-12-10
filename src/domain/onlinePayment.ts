/** Rules for online payments. Pure. */

export type OnlinePurpose = 'DUES' | 'REGISTRATION' | 'TEAM' | 'EXAM_FEES';
export type OnlineStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'REVIEW';

const toCents = (v: number | string): number => Math.round(Number(v) * 100);

/** Bachs wants money as a decimal string at the currency's precision, never a number: 5000 -> "5000.00". */
export const toDecimalString = (amount: number): string => (toCents(amount) / 100).toFixed(2);

/** What is still owed (never negative). */
export const amountOwed = (due: number, paid: number): number => Math.max(toCents(due) - toCents(paid), 0) / 100;

/** Same amount to the kobo (floating point must not decide whether a payment matches). */
export const sameAmount = (a: number | string, b: number | string): boolean => toCents(a) === toCents(b);

/**
 * A completed Bachs checkout may settle our payment only if it is ours, finished, and for exactly the amount and
 * currency we asked for. Returns the reason when it must not.
 */
export function checkoutProblem(
    expected: { id: string; amount: number | string; currency: string },
    checkout: { status: string; reference?: string | null; amount: string; currency: string },
): string | null {
    if (checkout.reference !== expected.id) return 'The checkout belongs to a different payment.';
    if (checkout.status !== 'completed') return `The checkout is ${checkout.status}, not completed.`;
    if (checkout.currency !== expected.currency) return `Paid in ${checkout.currency}, expected ${expected.currency}.`;
    if (!sameAmount(checkout.amount, expected.amount))
        return `Paid ${checkout.amount} ${checkout.currency}, expected ${toDecimalString(Number(expected.amount))}.`;
    return null;
}
