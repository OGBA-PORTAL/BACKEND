import { describe, expect, it } from 'vitest';
import { generateTempPassword } from '../../src/domain/passwords.js';

describe('generateTempPassword', () => {
    it('has the requested length and no ambiguous characters', () => {
        for (let i = 0; i < 200; i++) {
            const p = generateTempPassword();
            expect(p).toHaveLength(8);
            expect(p).not.toMatch(/[01OlI]/);
        }
    });
    it('is not repeated', () => {
        expect(new Set(Array.from({ length: 200 }, () => generateTempPassword())).size).toBe(200);
    });
});
