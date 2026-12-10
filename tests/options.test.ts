import { describe, expect, it } from 'vitest';
import { parseOptions, toOptionViews } from '../src/utils/options.js';

describe('parseOptions', () => {
    it('accepts arrays, JSON strings and double-encoded strings', () => {
        expect(parseOptions(['a', 'b'])).toEqual(['a', 'b']);
        expect(parseOptions('["a","b"]')).toEqual(['a', 'b']);
        expect(parseOptions(JSON.stringify(JSON.stringify(['a', 'b'])))).toEqual(['a', 'b']);
    });
    it('returns [] for garbage instead of throwing', () => {
        expect(parseOptions('not json')).toEqual([]);
        expect(parseOptions(null)).toEqual([]);
        expect(parseOptions({ a: 1 })).toEqual([]);
    });
    it('keeps original indexes as ids', () => {
        expect(toOptionViews(['x', 'y'])).toEqual([
            { id: 0, text: 'x' },
            { id: 1, text: 'y' },
        ]);
    });
});
