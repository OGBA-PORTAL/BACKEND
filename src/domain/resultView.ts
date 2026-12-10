/**
 * What each audience may see of an exam attempt, and the single definition of its outcome.
 *
 * An attempt is only PASSED/FAILED once an admin has entered LTC & Hiking scores, which stamps `assessedAt`.
 * Until then it is PENDING_ASSESSMENT — never "Failed". (`passed` can't tell the two apart: the column defaults to false.)
 */
export type Outcome = 'IN_PROGRESS' | 'PENDING_ASSESSMENT' | 'PASSED' | 'FAILED';

interface AttemptLike {
    status?: string | null;
    passed?: boolean | null;
    assessedAt?: string | null;
}

export function resultOutcome(attempt: AttemptLike): Outcome {
    if (attempt.status !== 'SUBMITTED') return 'IN_PROGRESS';
    if (!attempt.assessedAt) return 'PENDING_ASSESSMENT';
    return attempt.passed ? 'PASSED' : 'FAILED';
}

const OUTCOME_LABEL: Record<Outcome, string> = {
    IN_PROGRESS: 'In progress',
    PENDING_ASSESSMENT: 'Pending assessment',
    PASSED: 'Passed',
    FAILED: 'Failed',
};

/** Fields that reveal how the member did. Never sent to members/church admins unless the result is final and released. */
const SENSITIVE_FIELDS = ['score', 'totalPoints', 'passed', 'examScore', 'ltcScore', 'hikingScore'] as const;
/** Internal bookkeeping that members never need. */
const INTERNAL_FIELDS = ['answers', 'questions'] as const;

// Attempts come from untyped Supabase selects with embedded relations, so their shape is genuinely dynamic.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type MemberView = Record<string, any> & { outcome: string; statusDisplay: string };

type Attempt = Record<string, unknown> & AttemptLike & { isWithheld?: boolean | null };

/**
 * Shapes an attempt for a member or church admin.
 * - not released, or withheld → no scores at all
 * - released but not yet assessed → no scores either (a provisional 80% score would look like a failure)
 * - released and assessed → full scores
 */
export function presentForMember<T extends Attempt>(attempt: T, resultsReleased: boolean): MemberView {
    const base: Record<string, unknown> = { ...attempt };
    for (const f of INTERNAL_FIELDS) delete base[f];

    const outcome = resultOutcome(attempt);
    const withheld = !!attempt.isWithheld;
    const visible = resultsReleased && !withheld && (outcome === 'PASSED' || outcome === 'FAILED');

    if (!visible) {
        for (const f of SENSITIVE_FIELDS) base[f] = null;
    }

    let shownOutcome: Outcome | 'WITHHELD' | 'SUBMITTED' = outcome;
    let statusDisplay = OUTCOME_LABEL[outcome];
    if (withheld) {
        shownOutcome = 'WITHHELD';
        statusDisplay = 'Withheld';
    } else if (!resultsReleased && outcome !== 'IN_PROGRESS') {
        shownOutcome = 'SUBMITTED';
        statusDisplay = 'Submitted';
    }
    return { ...base, outcome: shownOutcome, statusDisplay };
}

/** Admins see everything, plus the outcome. */
export function presentForAdmin<T extends Attempt>(attempt: T): T & { outcome: Outcome; statusDisplay: string } {
    const outcome = resultOutcome(attempt);
    return { ...attempt, outcome, statusDisplay: OUTCOME_LABEL[outcome] };
}
