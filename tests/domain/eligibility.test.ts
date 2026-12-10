import { describe, expect, it } from 'vitest';
import { checkExamEligibility } from '../../src/domain/eligibility.js';

describe('checkExamEligibility', () => {
    it('allows only the exact next rank', () => {
        expect(checkExamEligibility(3, 4).eligible).toBe(true);
        expect(checkExamEligibility(3, 3).eligible).toBe(false);
        expect(checkExamEligibility(3, 5).eligible).toBe(false);
    });
    it('treats a member with no rank as level 0', () => {
        expect(checkExamEligibility(null, 1).eligible).toBe(true);
        expect(checkExamEligibility(undefined, 2).eligible).toBe(false);
    });
    it('explains which level the member is eligible for', () => {
        const r = checkExamEligibility(2, 7);
        expect(r.nextLevel).toBe(3);
        expect(r.reason).toContain('Level 3');
    });
});
