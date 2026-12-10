import { describe, expect, it } from 'vitest';
import { isPastDeadline, secondsRemaining } from '../../src/domain/attemptTiming.js';

const start = new Date('2026-12-01T10:00:00Z');
const at = (secs: number) => new Date(start.getTime() + secs * 1000);

describe('attempt timing', () => {
    it('counts down and never goes negative', () => {
        expect(secondsRemaining(start, 30, at(0))).toBe(1800);
        expect(secondsRemaining(start, 30, at(600))).toBe(1200);
        expect(secondsRemaining(start, 30, at(9999))).toBe(0);
    });
    it('defaults to 60 minutes when duration is missing', () => {
        expect(secondsRemaining(start, null, at(0))).toBe(3600);
    });
    it('allows a grace window after time is up, then closes', () => {
        expect(isPastDeadline(start, 30, at(1800))).toBe(false);
        expect(isPastDeadline(start, 30, at(1830))).toBe(false);
        expect(isPastDeadline(start, 30, at(1831))).toBe(true);
    });
});
