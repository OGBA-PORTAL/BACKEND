import { describe, expect, it } from 'vitest';
import { presentForAdmin, presentForMember, resultOutcome } from '../../src/domain/resultView.js';

const submitted = { id: 'a', status: 'SUBMITTED', score: 40, examScore: 50, ltcScore: 0, hikingScore: 0, totalPoints: 10, answers: { q: 1 }, questions: ['q'] };

describe('resultOutcome (A3)', () => {
    it('is pending — not failed — until an assessment has been entered', () => {
        expect(resultOutcome({ ...submitted, passed: null })).toBe('PENDING_ASSESSMENT');
        expect(resultOutcome({ ...submitted, passed: undefined })).toBe('PENDING_ASSESSMENT');
    });
    it('is PASSED/FAILED only after assessment', () => {
        expect(resultOutcome({ ...submitted, passed: true })).toBe('PASSED');
        expect(resultOutcome({ ...submitted, passed: false })).toBe('FAILED');
    });
    it('is IN_PROGRESS before submission', () => {
        expect(resultOutcome({ status: 'STARTED', passed: null })).toBe('IN_PROGRESS');
    });
});

describe('presentForMember (B1)', () => {
    it('leaks no score data before release', () => {
        const v = presentForMember({ ...submitted, passed: true }, false);
        for (const f of ['score', 'examScore', 'ltcScore', 'hikingScore', 'totalPoints', 'passed']) expect(v[f]).toBeNull();
        expect(v.answers).toBeUndefined();
        expect(v.statusDisplay).toBe('Submitted');
    });
    it('hides everything when withheld, even if released', () => {
        const v = presentForMember({ ...submitted, passed: true, isWithheld: true }, true);
        expect(v.score).toBeNull();
        expect(v.statusDisplay).toBe('Withheld');
    });
    it('hides the provisional score when released but not yet assessed (A3)', () => {
        const v = presentForMember({ ...submitted, passed: null }, true);
        expect(v.score).toBeNull();
        expect(v.outcome).toBe('PENDING_ASSESSMENT');
        expect(v.statusDisplay).toBe('Pending assessment');
    });
    it('shows full scores once released and assessed', () => {
        const v = presentForMember({ ...submitted, score: 72, passed: true }, true);
        expect(v).toMatchObject({ score: 72, examScore: 50, outcome: 'PASSED', statusDisplay: 'Passed' });
        expect(v.answers).toBeUndefined();
    });
});

describe('presentForAdmin', () => {
    it('keeps all data and adds the outcome', () => {
        const v = presentForAdmin({ ...submitted, passed: null });
        expect(v.score).toBe(40);
        expect(v.outcome).toBe('PENDING_ASSESSMENT');
    });
});
