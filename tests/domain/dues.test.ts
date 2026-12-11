import { describe, expect, it } from 'vitest';
import { duesBlockExam, duesStatus, duesTotals, outstanding } from '../../src/domain/dues.js';

describe('dues', () => {
    it('is paid once payments cover the amount; a waiver to 0 is paid', () => {
        expect(duesStatus(50000, 20000)).toBe('PENDING');
        expect(duesStatus(50000, 50000)).toBe('PAID');
        expect(duesStatus(50000, 60000)).toBe('PAID');
        expect(duesStatus(0, 0)).toBe('PAID');
    });
    it('outstanding never goes negative', () => {
        expect(outstanding(50000, 20000)).toBe(30000);
        expect(outstanding(50000, 70000)).toBe(0);
    });
    it('totals across churches', () => {
        const t = duesTotals([
            { amountDue: 50000, amountPaid: 50000, paymentStatus: 'PAID' },
            { amountDue: 50000, amountPaid: 20000, paymentStatus: 'PENDING' },
            { amountDue: 50000, amountPaid: 0, paymentStatus: 'PENDING' },
        ]);
        expect(t).toEqual({ churches: 3, paid: 1, expected: 150000, collected: 70000, outstanding: 80000 });
    });
});

describe('association permission', () => {
    it('lifts the exam block for a part-paid church', () => {
        const row = { amountDue: 50000, amountPaid: 20000 };
        expect(duesBlockExam(true, row)).toBe(true);
        expect(duesBlockExam(true, { ...row, examsAllowedAt: '2026-12-01T00:00:00Z' })).toBe(false);
    });
});
