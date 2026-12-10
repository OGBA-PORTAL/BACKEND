import { describe, expect, it } from 'vitest';
import { cleanAssessmentScore, computeResult, gradeAnswers, provisionalScore } from '../../src/domain/grading.js';

const questions = [
    { id: 'a', correctOption: 1, points: 2 },
    { id: 'b', correctOption: 3, points: 2 },
    { id: 'c', correctOption: 0, points: 1 },
];

describe('gradeAnswers', () => {
    it('sums points for correct answers and returns a rounded percentage', () => {
        expect(gradeAnswers(questions, { a: 1, b: 3, c: 2 })).toEqual({ rawScore: 4, maxScore: 5, percentage: 80 });
    });
    it('ignores unknown question ids and unanswered questions', () => {
        expect(gradeAnswers(questions, { zzz: 1 })).toEqual({ rawScore: 0, maxScore: 5, percentage: 0 });
    });
    it('does not divide by zero when there are no questions', () => {
        expect(gradeAnswers([], {}).percentage).toBe(0);
    });
});

describe('computeResult (80/10/10)', () => {
    it('weights the exam at 80% and adds LTC and Hiking', () => {
        expect(computeResult({ examPercentage: 100, ltcScore: 10, hikingScore: 10, passMark: 50 })).toEqual({
            score: 100,
            passed: true,
        });
        expect(computeResult({ examPercentage: 50, ltcScore: 5, hikingScore: 5, passMark: 50 })).toEqual({
            score: 50,
            passed: true,
        });
    });
    it('fails below the pass mark and passes exactly at it', () => {
        expect(computeResult({ examPercentage: 60, ltcScore: 0, hikingScore: 0, passMark: 50 }).passed).toBe(false); // 48
        expect(computeResult({ examPercentage: 62.5, ltcScore: 0, hikingScore: 0, passMark: 50 }).passed).toBe(true); // 50
    });
    it('caps LTC and Hiking at 10 each so they cannot inflate a score', () => {
        expect(computeResult({ examPercentage: 0, ltcScore: 500, hikingScore: 500, passMark: 50 }).score).toBe(20);
    });
    it('treats junk input as zero', () => {
        expect(computeResult({ examPercentage: undefined, ltcScore: 'abc', hikingScore: -4, passMark: null })).toEqual({
            score: 0,
            passed: false,
        });
    });
    it('defaults the pass mark to 50', () => {
        expect(computeResult({ examPercentage: 100, ltcScore: 0, hikingScore: 0, passMark: undefined }).passed).toBe(
            true,
        ); // 80
    });
});

describe('helpers', () => {
    it('cleanAssessmentScore clamps to [0, max]', () => {
        expect(cleanAssessmentScore(7, 10)).toBe(7);
        expect(cleanAssessmentScore(11, 10)).toBe(10);
        expect(cleanAssessmentScore(-1, 10)).toBe(0);
        expect(cleanAssessmentScore(NaN, 10)).toBe(0);
    });
    it('provisionalScore is the exam portion only', () => {
        expect(provisionalScore(75)).toBe(60);
    });
});
