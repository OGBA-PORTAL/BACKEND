/** Annual dues rules. Pure. */

export type DuesStatus = 'PENDING' | 'PAID';

/** Paid once payments cover what is due (a waiver to 0 counts as paid). */
export const duesStatus = (amountDue: number, amountPaid: number): DuesStatus =>
    amountPaid >= amountDue ? 'PAID' : 'PENDING';

export const outstanding = (amountDue: number, amountPaid: number) => Math.max(amountDue - amountPaid, 0);

/** The share of its annual dues a church must have paid before its members may sit exams. */
export const DUES_EXAM_SHARE = 0.5;

/** The least a church must have paid, in naira, for exams to open (half the amount due, rounded up to the kobo). */
export const duesNeededForExams = (amountDue: number): number =>
    Math.ceil(Math.round(Number(amountDue) * 100) * DUES_EXAM_SHARE) / 100;

/**
 * Does a church's annual dues stop its members sitting an exam? Only when the association has set that church's
 * amount for the year and the church has paid less than half of it. Half or more (or all) opens exams. No year, or no
 * amount set for this church yet, never blocks: nobody can be stopped over money they were never told they owe. An
 * association permission (`examsAllowedAt`) lifts the block.
 */
export function duesBlockExam(
    yearSet: boolean,
    row: { amountDue: number; amountPaid: number; examsAllowedAt?: string | null } | null,
): boolean {
    if (!yearSet || !row) return false;
    if (row.examsAllowedAt) return false; // the association let this church's members sit despite a low payment
    const due = Number(row.amountDue);
    if (due <= 0) return false;
    return Math.round(Number(row.amountPaid) * 100) < Math.round(duesNeededForExams(due) * 100);
}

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
