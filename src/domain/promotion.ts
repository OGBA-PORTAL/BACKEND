/**
 * Who is promoted at RA Week. A member qualifies when they PASSED the exam for their exact next rank
 * (final result, released, not withheld). They move up one level. Pure: callers load the data.
 */
import { resultOutcome } from './resultView.js';

export interface Candidate {
    attemptId: string;
    userId: string;
    /** The member's current rank level (null/undefined = no rank yet = level 0). */
    memberLevel: number | null | undefined;
    examLevel: number;
    examRankId: string;
    status?: string | null;
    passed?: boolean | null;
    assessedAt?: string | null;
    isWithheld?: boolean | null;
    resultsReleased?: boolean | null;
}

export type SkipReason = 'NOT_FINAL' | 'NOT_PASSED' | 'WITHHELD' | 'NOT_RELEASED' | 'NOT_NEXT_RANK';

export interface Promotion {
    attemptId: string;
    userId: string;
    fromLevel: number;
    toLevel: number;
    toRankId: string;
}
export interface Plan {
    promotions: Promotion[];
    skipped: { userId: string; attemptId: string; reason: SkipReason }[];
}

export function planPromotions(candidates: Candidate[]): Plan {
    const promotions = new Map<string, Promotion>();
    const skipped: Plan['skipped'] = [];

    for (const c of candidates) {
        const outcome = resultOutcome(c);
        let reason: SkipReason | null = null;
        if (outcome === 'PENDING_ASSESSMENT' || outcome === 'IN_PROGRESS') reason = 'NOT_FINAL';
        else if (outcome === 'FAILED') reason = 'NOT_PASSED';
        else if (c.isWithheld) reason = 'WITHHELD';
        else if (!c.resultsReleased) reason = 'NOT_RELEASED';
        else if (c.examLevel !== (c.memberLevel ?? 0) + 1) reason = 'NOT_NEXT_RANK'; // already promoted, or an old pass

        if (reason) {
            skipped.push({ userId: c.userId, attemptId: c.attemptId, reason });
            continue;
        }
        // One step per member, even if they somehow hold two qualifying attempts
        if (!promotions.has(c.userId)) {
            promotions.set(c.userId, {
                attemptId: c.attemptId,
                userId: c.userId,
                fromLevel: c.memberLevel ?? 0,
                toLevel: c.examLevel,
                toRankId: c.examRankId,
            });
        }
    }
    return { promotions: [...promotions.values()], skipped };
}
