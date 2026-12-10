import { describe, expect, it } from 'vitest';
import {
    initialPaymentStatus,
    paymentStatusAfter,
    registrationBlock,
    tallyByChurch,
} from '../../src/domain/programmes.js';

const open = { status: 'PUBLISHED' as const, capacity: null, fee: null, registrationDeadline: null };
const now = new Date('2026-12-10T12:00:00Z');

describe('registrationBlock', () => {
    it('allows an open programme', () => expect(registrationBlock(open, 0, now)).toBeNull());
    it('blocks by status', () => {
        expect(registrationBlock({ ...open, status: 'DRAFT' }, 0, now)).toBe('NOT_OPEN');
        expect(registrationBlock({ ...open, status: 'CLOSED' }, 0, now)).toBe('CLOSED');
        expect(registrationBlock({ ...open, status: 'CANCELLED' }, 0, now)).toBe('CANCELLED');
    });
    it('enforces the deadline', () => {
        expect(registrationBlock({ ...open, registrationDeadline: '2026-12-10T11:59:00Z' }, 0, now)).toBe(
            'DEADLINE_PASSED',
        );
        expect(registrationBlock({ ...open, registrationDeadline: '2026-12-10T12:01:00Z' }, 0, now)).toBeNull();
    });
    it('enforces capacity including multi-member adds', () => {
        const p = { ...open, capacity: 10 };
        expect(registrationBlock(p, 9, now)).toBeNull();
        expect(registrationBlock(p, 10, now)).toBe('FULL');
        expect(registrationBlock(p, 8, now, 3)).toBe('FULL');
        expect(registrationBlock(p, 7, now, 3)).toBeNull();
    });
});

describe('payments', () => {
    it('free programmes need no payment, paid ones start pending', () => {
        expect(initialPaymentStatus({ fee: null })).toBe('NOT_REQUIRED');
        expect(initialPaymentStatus({ fee: 0 })).toBe('NOT_REQUIRED');
        expect(initialPaymentStatus({ fee: 2000 })).toBe('PENDING');
    });
    it('part-payments stay pending until the fee is covered', () => {
        expect(paymentStatusAfter(2000, 500)).toBe('PENDING');
        expect(paymentStatusAfter(2000, 2000)).toBe('PAID');
        expect(paymentStatusAfter(2000, 2500)).toBe('PAID');
    });
});

describe('tallyByChurch', () => {
    it('counts per church, sorted by name', () => {
        const rows = [
            { churchId: 'b', churchName: 'Beta', checkedIn: true, paymentStatus: 'PAID' as const, amountPaid: 1000 },
            { churchId: 'a', churchName: 'Alpha', checkedIn: false, paymentStatus: 'PENDING' as const, amountPaid: 0 },
            { churchId: 'b', churchName: 'Beta', checkedIn: false, paymentStatus: 'PENDING' as const, amountPaid: 300 },
        ];
        expect(tallyByChurch(rows)).toEqual([
            { churchId: 'a', churchName: 'Alpha', registered: 1, attended: 0, paid: 0, collected: 0 },
            { churchId: 'b', churchName: 'Beta', registered: 2, attended: 1, paid: 1, collected: 1300 },
        ]);
    });
});
