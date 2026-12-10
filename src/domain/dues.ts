/** Annual dues rules. Pure. */

export type DuesStatus = 'PENDING' | 'PAID';

/** Paid once payments cover what is due (a waiver to 0 counts as paid). */
export const duesStatus = (amountDue: number, amountPaid: number): DuesStatus =>
    amountPaid >= amountDue ? 'PAID' : 'PENDING';

export const outstanding = (amountDue: number, amountPaid: number) => Math.max(amountDue - amountPaid, 0);

export interface DuesTotals {
    churches: number;
    paid: number;
    expected: number;
    collected: number;
    outstanding: number;
}

export function duesTotals(rows: { amountDue: number; amountPaid: number; paymentStatus: DuesStatus }[]): DuesTotals {
    return rows.reduce<DuesTotals>(
        (t, r) => ({
            churches: t.churches + 1,
            paid: t.paid + (r.paymentStatus === 'PAID' ? 1 : 0),
            expected: t.expected + Number(r.amountDue),
            collected: t.collected + Number(r.amountPaid),
            outstanding: t.outstanding + outstanding(Number(r.amountDue), Number(r.amountPaid)),
        }),
        { churches: 0, paid: 0, expected: 0, collected: 0, outstanding: 0 },
    );
}
