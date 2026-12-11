/** Exam fee rules. Pure. The fee follows the rank being sat, in three categories. */

export interface FeeRate {
    id?: string;
    category: string;
    label: string;
    minLevel: number;
    maxLevel: number;
    amount: number;
}

/** What the rates should be if the table is empty. Mirrors the migration seed. */
export const DEFAULT_RATES: FeeRate[] = [
    {
        category: 'JUNIOR',
        label: 'Junior Ambassador (Assistant Intern to Senior Intern)',
        minLevel: 1,
        maxLevel: 3,
        amount: 2000,
    },
    { category: 'INTERMEDIATE', label: 'Intermediate (Envoy to Dean)', minLevel: 4, maxLevel: 7, amount: 3000 },
    { category: 'SENIOR', label: 'Senior (Ambassador to the last rank)', minLevel: 8, maxLevel: 999, amount: 5000 },
];

/** The exam a member sits next: their rank level + 1 (level 1 when they have no rank), or null past the last rank. */
export function nextExamLevel(currentLevel: number | null | undefined, topLevel: number): number | null {
    const next = (currentLevel ?? 0) + 1;
    return next > topLevel ? null : next;
}

/** The rate covering a rank level, or null when none does (then that exam is free). */
export function rateFor(level: number, rates: FeeRate[]): FeeRate | null {
    return rates.find((r) => level >= r.minLevel && level <= r.maxLevel) ?? null;
}

/** Two rates must never claim the same level, and a rate must not run backwards. Returns the problem, if any. */
export function ratesProblem(rates: FeeRate[]): string | null {
    for (const r of rates) if (r.maxLevel < r.minLevel) return `${r.category}: the last level is before the first.`;
    const sorted = [...rates].sort((a, b) => a.minLevel - b.minLevel);
    for (let i = 1; i < sorted.length; i++) {
        if (sorted[i].minLevel <= sorted[i - 1].maxLevel)
            return `${sorted[i - 1].category} and ${sorted[i].category} overlap.`;
    }
    return null;
}

/** Can this voucher be used to start an exam? Fully paid, or part paid and allowed by the association. */
export function feeUsable(f: { amount: number; amountPaid: number; allowedAt?: string | null }): boolean {
    return Number(f.amountPaid) >= Number(f.amount) || !!f.allowedAt;
}
