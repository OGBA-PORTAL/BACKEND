import { describe, expect, it } from 'vitest';
import {
    amountOwed,
    availableInstalments,
    checkoutProblem,
    instalmentAmount,
    isPartPaid,
    ledgerBalance,
    orgExamPriceProblem,
    payoutProblem,
    sameAmount,
    splitOrgPayment,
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

describe('organisation exam money', () => {
    it('our fee per head comes out of the price and the two parts add back to it', () => {
        expect(splitOrgPayment(2500, 300)).toEqual({ platformFee: 300, orgAmount: 2200 });
        expect(splitOrgPayment(2500, 0)).toEqual({ platformFee: 0, orgAmount: 2500 });
        const odd = splitOrgPayment(1999.99, 250.5);
        expect(odd.platformFee + odd.orgAmount).toBeCloseTo(1999.99, 2);
    });
    it('the fee never exceeds the price', () => {
        expect(splitOrgPayment(200, 300)).toEqual({ platformFee: 200, orgAmount: 0 });
    });
    it('a price is free or covers our fee', () => {
        expect(orgExamPriceProblem(0, 300)).toBeNull();
        expect(orgExamPriceProblem(null, 300)).toBeNull();
        expect(orgExamPriceProblem(300, 300)).toBeNull();
        expect(orgExamPriceProblem(299, 300)).toMatch(/at least ₦300/);
    });
    it('the balance is charges less payouts, to the kobo', () => {
        expect(ledgerBalance([{ amount: 2200 }, { amount: 2200 }, { amount: -3000 }])).toBe(1400);
        expect(ledgerBalance([{ amount: 0.1 }, { amount: 0.2 }])).toBe(0.3);
        expect(ledgerBalance([])).toBe(0);
    });
    it('a payout cannot exceed what is owed', () => {
        expect(payoutProblem(1400, 1400)).toBeNull();
        expect(payoutProblem(1400.01, 1400)).toMatch(/more than is owed/);
        expect(payoutProblem(0, 1400)).toMatch(/above zero/);
    });
});
