import { describe, expect, it } from 'vitest';
import { duesBlockExam, duesNeededForExams } from '../../src/domain/dues.js';
import { DEFAULT_RATES, nextExamLevel, rateFor, ratesProblem } from '../../src/domain/examFees.js';

describe('exam fee categories', () => {
    const fee = (level: number) => rateFor(level, DEFAULT_RATES);
    it('Junior (Assistant Intern to Senior Intern, levels 1-3) pays 2000', () => {
        for (const l of [1, 2, 3]) expect(fee(l)).toMatchObject({ category: 'JUNIOR', amount: 2000 });
    });
    it('Intermediate (Envoy to Dean, levels 4-7) pays 3000', () => {
        for (const l of [4, 5, 6, 7]) expect(fee(l)).toMatchObject({ category: 'INTERMEDIATE', amount: 3000 });
    });
    it('Senior (Ambassador to the last rank, levels 8-10 and beyond) pays 5000', () => {
        for (const l of [8, 9, 10, 11]) expect(fee(l)).toMatchObject({ category: 'SENIOR', amount: 5000 });
    });
    it('a level no rate covers is free', () => expect(rateFor(0, DEFAULT_RATES)).toBeNull());
    it('a member with no rank sits level 1; the last rank has no next exam', () => {
        expect(nextExamLevel(null, 10)).toBe(1);
        expect(nextExamLevel(3, 10)).toBe(4);
        expect(nextExamLevel(10, 10)).toBeNull();
    });
    it('rejects overlapping or backwards rates', () => {
        expect(ratesProblem(DEFAULT_RATES)).toBeNull();
        expect(ratesProblem([{ ...DEFAULT_RATES[0], maxLevel: 4 }, DEFAULT_RATES[1]])).toMatch(/overlap/);
        expect(ratesProblem([{ ...DEFAULT_RATES[0], minLevel: 5, maxLevel: 2 }])).toMatch(/before/);
    });
});

describe('annual dues gate', () => {
    const row = (amountDue: number, amountPaid: number) => ({ amountDue, amountPaid });
    it('no dues year set up: nothing blocks', () => expect(duesBlockExam(false, null)).toBe(false));
    it('year set, church paid: open', () => expect(duesBlockExam(true, row(50000, 50000))).toBe(false));
    it('year set, church paid less than half or nothing: blocked', () => {
        expect(duesBlockExam(true, row(50000, 20000))).toBe(true);
        expect(duesBlockExam(true, row(50000, 24999.99))).toBe(true);
        expect(duesBlockExam(true, row(30000, 0))).toBe(true);
    });
    it('year set, church paid half or more but not all: open', () => {
        expect(duesBlockExam(true, row(50000, 25000))).toBe(false);
        expect(duesBlockExam(true, row(50000, 40000))).toBe(false);
        expect(duesBlockExam(true, row(30001, 15000.5))).toBe(false); // half of an odd amount, to the kobo
        expect(duesBlockExam(true, row(30001, 15000.49))).toBe(true);
    });
    it('says how much half is', () => {
        expect(duesNeededForExams(50000)).toBe(25000);
        expect(duesNeededForExams(30001)).toBe(15000.5);
        expect(duesNeededForExams(0)).toBe(0);
    });
    it('year set but no amount given to this church yet: not blocked', () =>
        expect(duesBlockExam(true, null)).toBe(false));
    it('a waived church (owes 0) is open', () => expect(duesBlockExam(true, row(0, 0))).toBe(false));
});
