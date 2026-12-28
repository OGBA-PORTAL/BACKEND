import { describe, expect, it } from 'vitest';
import { generateTempPassword } from '../../src/domain/passwords.js';

describe('generateTempPassword', () => {
    it('has the requested length and no ambiguous characters', () => {
        for (let i = 0; i < 200; i++) {
            const p = generateTempPassword();
            expect(p).toHaveLength(10);
            expect(p).not.toMatch(/[01OlI]/);
        }
    });
    it('is not repeated', () => {
        expect(new Set(Array.from({ length: 200 }, () => generateTempPassword())).size).toBe(200);
    });
});

import { passwordProblem } from '../../src/domain/passwords.js';
import { lockMinutes } from '../../src/domain/loginLock.js';

describe('passwordProblem', () => {
    it('keeps the length rule by role', () => {
        expect(passwordProblem('RA', 'x7Kp2mQ')).toMatch(/at least 8/);
        expect(passwordProblem('RA', 'x7Kp2mQ9')).toBeNull();
        expect(passwordProblem('CHURCH_ADMIN', 'x7Kp2mQ9')).toMatch(/at least 10/);
    });
    it('refuses common, repeated and personal passwords', () => {
        expect(passwordProblem('RA', 'password123')).toMatch(/too easy/);
        expect(passwordProblem('RA', 'aaaaaaaaaa')).toMatch(/too easy/);
        expect(passwordProblem('RA', '1234567890')).toMatch(/too easy/);
        expect(passwordProblem('RA', 'adebayo22', { firstName: 'Adebayo22' })).toMatch(/name/);
        expect(passwordProblem('RA', 'RA/OGBA/ABC/2026/0001', { raNumber: 'RA/OGBA/ABC/2026/0001' })).toMatch(/name/);
    });
});

describe('lockMinutes', () => {
    it('locks every fifth wrong password for longer each round, up to six hours', () => {
        expect([1, 4, 6].map(lockMinutes)).toEqual([0, 0, 0]);
        expect([5, 10, 15, 20, 25].map(lockMinutes)).toEqual([15, 60, 360, 360, 360]);
    });
});
