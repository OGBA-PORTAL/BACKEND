import { describe, expect, it } from 'vitest';
import { FEE_RULES, gatewayCharge, payerFee, quote } from '../../src/domain/gatewayFees.js';

const kobo = (n: number) => Math.round(n * 100);

describe('what the gateway takes', () => {
    it('follows Bachs’s published examples', () => {
        expect(gatewayCharge(100_000, 'TRANSFER')).toBe(1500);
        expect(gatewayCharge(500_000, 'TRANSFER')).toBe(2000);
        expect(gatewayCharge(50_000, 'CARD')).toBe(1000);
        expect(gatewayCharge(300_000, 'CARD')).toBe(2000);
    });
    it('stays at the cap: never cap plus percentage', () => {
        expect(gatewayCharge(133_333.34, 'TRANSFER')).toBe(2000);
        expect(gatewayCharge(10_000_000, 'CARD')).toBe(2000);
    });
    it('matches the live test: ₦500 by transfer was charged ₦7.50', () =>
        expect(gatewayCharge(500, 'TRANSFER')).toBe(7.5));
});

describe('the charge the payer adds', () => {
    it('leaves exactly the price after the gateway takes its cut', () => {
        for (const method of ['CARD', 'TRANSFER'] as const)
            for (const price of [
                100, 500, 2000, 3000, 5000, 12_345.67, 30_000, 99_999, 100_000, 130_000, 250_000, 1_000_000,
            ]) {
                const fee = payerFee(price, method);
                const total = price + fee;
                expect(kobo(total) - kobo(gatewayCharge(total, method))).toBeGreaterThanOrEqual(kobo(price));
                // and the payer is never over-charged by more than a few kobo
                expect(kobo(total) - kobo(gatewayCharge(total, method)) - kobo(price)).toBeLessThan(3);
            }
    });
    it('is the percentage grossed up under the cap', () => {
        expect(quote(10_000, 'TRANSFER')).toEqual({ method: 'TRANSFER', price: 10_000, fee: 152.29, total: 10_152.29 });
        expect(quote(10_000, 'CARD').fee).toBe(204.09);
    });
    it('is the cap once the payment is big enough', () => {
        expect(payerFee(250_000, 'TRANSFER')).toBe(FEE_RULES.TRANSFER.cap);
        expect(payerFee(250_000, 'CARD')).toBe(FEE_RULES.CARD.cap);
        expect(quote(1_000_000, 'CARD').total).toBe(1_002_000);
    });
    it('is nothing for a free payment', () => {
        expect(payerFee(0, 'CARD')).toBe(0);
        expect(payerFee(-5, 'TRANSFER')).toBe(0);
    });
});
