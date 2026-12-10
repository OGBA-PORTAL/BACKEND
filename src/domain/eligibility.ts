/** Rank progression: a member may only sit the promotion exam for their exact next rank. */
export interface EligibilityResult {
    eligible: boolean;
    /** The rank level whose exam the member may take. */
    nextLevel: number;
    reason?: string;
}

/** New members without a rank are treated as level 0, so their next exam is level 1. */
export function checkExamEligibility(
    memberRankLevel: number | null | undefined,
    examRankLevel: number,
): EligibilityResult {
    const nextLevel = (memberRankLevel ?? 0) + 1;
    if (examRankLevel === nextLevel) return { eligible: true, nextLevel };
    return {
        eligible: false,
        nextLevel,
        reason: `You are only eligible to take the promotional exam for your exact next rank (Level ${nextLevel}).`,
    };
}
