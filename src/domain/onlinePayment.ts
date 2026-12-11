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

// ---------- part payments ----------
/** The shares a payer may choose. Fixed on purpose: the browser sends a code, never an amount. */
export const INSTALMENTS = ['FULL', 'HALF', 'QUARTER'] as const;
export type Instalment = (typeof INSTALMENTS)[number];
const SHARE: Record<Exclude<Instalment, 'FULL'>, number> = { HALF: 0.5, QUARTER: 0.25 };

/**
 * What one instalment charges: FULL is the whole balance; HALF and QUARTER are that share of the total due, but never
 * more than is still owed (so the last instalment cannot overpay). Zero when nothing is owed.
 */
export function instalmentAmount(due: number, paid: number, code: Instalment = 'FULL'): number {
    const owed = toCents(amountOwed(due, paid));
    if (owed <= 0) return 0;
    if (code === 'FULL') return owed / 100;
    return Math.min(owed, Math.round(toCents(due) * SHARE[code])) / 100;
}

/** The choices to offer: the full balance always, and a share only while it is smaller than the balance. */
export function availableInstalments(due: number, paid: number): { code: Instalment; amount: number }[] {
    const owed = amountOwed(due, paid);
    if (owed <= 0) return [];
    const out: { code: Instalment; amount: number }[] = [];
    for (const code of ['QUARTER', 'HALF'] as const) {
        const amount = instalmentAmount(due, paid, code);
        if (amount > 0 && amount < owed) out.push({ code, amount });
    }
    return [...out, { code: 'FULL', amount: owed }];
}

/** Part paid: some money in, but not all. Only such items can be unlocked by hand. */
export const isPartPaid = (due: number, paid: number): boolean => toCents(paid) > 0 && toCents(paid) < toCents(due);
