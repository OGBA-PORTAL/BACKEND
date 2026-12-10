import { describe, expect, it } from 'vitest';
import { Candidate, planPromotions } from '../../src/domain/promotion.js';

const ok = (over: Partial<Candidate> = {}): Candidate => ({
    attemptId: 'a1',
    userId: 'u1',
    memberLevel: 1,
    examLevel: 2,
    examRankId: 'r2',
    status: 'SUBMITTED',
    passed: true,
    assessedAt: '2027-01-01',
    isWithheld: false,
    resultsReleased: true,
    ...over,
});

describe('planPromotions', () => {
    it('promotes a final, released pass for the exact next rank by one level', () => {
        expect(planPromotions([ok()]).promotions).toEqual([
            { attemptId: 'a1', userId: 'u1', fromLevel: 1, toLevel: 2, toRankId: 'r2' },
        ]);
    });
    it('a member with no rank is level 0, so level 1 is next', () => {
        const p = planPromotions([ok({ memberLevel: null, examLevel: 1, examRankId: 'r1' })]);
        expect(p.promotions[0]).toMatchObject({ fromLevel: 0, toLevel: 1 });
    });
    it('skips failed, unassessed, withheld and unreleased results, with the reason', () => {
        const plan = planPromotions([
            ok({ attemptId: 'f', passed: false }),
            ok({ attemptId: 'p', assessedAt: null }),
            ok({ attemptId: 'w', isWithheld: true }),
            ok({ attemptId: 'n', resultsReleased: false }),
        ]);
        expect(plan.promotions).toHaveLength(0);
        expect(plan.skipped.map((s) => s.reason)).toEqual(['NOT_PASSED', 'NOT_FINAL', 'WITHHELD', 'NOT_RELEASED']);
    });
    it('is idempotent: once promoted, the same pass no longer matches the next rank', () => {
        expect(planPromotions([ok({ memberLevel: 2 })]).skipped[0].reason).toBe('NOT_NEXT_RANK');
    });
    it('never jumps ranks and never promotes a member twice in one run', () => {
        expect(planPromotions([ok({ examLevel: 3 })]).promotions).toHaveLength(0);
        const two = planPromotions([ok({ attemptId: 'x' }), ok({ attemptId: 'y' })]);
        expect(two.promotions).toHaveLength(1);
    });
});
