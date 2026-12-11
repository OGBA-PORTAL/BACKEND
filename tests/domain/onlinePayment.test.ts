import { describe, expect, it } from 'vitest';
import {
    amountOwed,
    availableInstalments,
    checkoutProblem,
    instalmentAmount,
    isPartPaid,
    sameAmount,
    toDecimalString,
} from '../../src/domain/onlinePayment.js';

describe('online payment rules', () => {
    it('sends money as a two-decimal string, never a float', () => {
        expect(toDecimalString(5000)).toBe('5000.00');
        expect(toDecimalString(0.1 + 0.2)).toBe('0.30');
        expect(toDecimalString(1999.995)).toBe('2000.00');
    });
    it('owed is never negative and ignores float noise', () => {
        expect(amountOwed(50000, 20000)).toBe(30000);
        expect(amountOwed(100, 150)).toBe(0);
        expect(amountOwed(0.3, 0.1 + 0.2)).toBe(0);
    });
    it('compares amounts to the kobo', () => {
        expect(sameAmount('5000.00', 5000)).toBe(true);
        expect(sameAmount('5000.01', 5000)).toBe(false);
    });
    const expected = { id: 'pay-1', amount: 5000, currency: 'NGN' };
    const ok = { status: 'completed', reference: 'pay-1', amount: '5000.00', currency: 'NGN' };
    it('accepts only a completed checkout for exactly the amount, currency and reference expected', () => {
        expect(checkoutProblem(expected, ok)).toBeNull();
        expect(checkoutProblem(expected, { ...ok, status: 'open' })).toMatch(/not completed/);
        expect(checkoutProblem(expected, { ...ok, amount: '4999.00' })).toMatch(/expected 5000.00/);
        expect(checkoutProblem(expected, { ...ok, currency: 'USD' })).toMatch(/expected NGN/);
        expect(checkoutProblem(expected, { ...ok, reference: 'other' })).toMatch(/different payment/);
    });
});

describe('instalments', () => {
    it('FULL charges the balance; HALF and QUARTER are shares of the total due', () => {
        expect(instalmentAmount(50000, 0, 'FULL')).toBe(50000);
        expect(instalmentAmount(50000, 0, 'HALF')).toBe(25000);
        expect(instalmentAmount(50000, 0, 'QUARTER')).toBe(12500);
    });
    it('never charges more than is still owed, and nothing when settled', () => {
        expect(instalmentAmount(50000, 40000, 'HALF')).toBe(10000);
        expect(instalmentAmount(50000, 50000, 'HALF')).toBe(0);
        expect(instalmentAmount(50000, 60000, 'FULL')).toBe(0);
    });
    it('rounds to the kobo', () => {
        expect(instalmentAmount(3333.33, 0, 'HALF')).toBe(1666.67);
    });
    it('offers a share only while it is smaller than the balance', () => {
        expect(availableInstalments(50000, 0).map((o) => o.code)).toEqual(['QUARTER', 'HALF', 'FULL']);
        expect(availableInstalments(50000, 30000).map((o) => o.code)).toEqual(['QUARTER', 'FULL']);
        expect(availableInstalments(50000, 45000).map((o) => o.code)).toEqual(['FULL']);
        expect(availableInstalments(50000, 50000)).toEqual([]);
    });
    it('part paid means some, not all', () => {
        expect(isPartPaid(5000, 0)).toBe(false);
        expect(isPartPaid(5000, 1000)).toBe(true);
        expect(isPartPaid(5000, 5000)).toBe(false);
    });
});
