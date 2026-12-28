import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));

const { generateRaNumber } = await import('../src/utils/raGenerator.js');
const year = new Date().getFullYear();

beforeEach(() => {
    db = createFakeSupabase({
        churches: [
            { id: 'c1', code: 'TBC' },
            { id: 'c2', code: 'VBC' },
        ],
        users: [],
    });
});

describe('generateRaNumber', () => {
    it('counts up per church', async () => {
        expect(await generateRaNumber('c1')).toBe(`RA/OGBA/TBC/${year}/0001`);
        expect(await generateRaNumber('c1')).toBe(`RA/OGBA/TBC/${year}/0002`);
        expect(await generateRaNumber('c2')).toBe(`RA/OGBA/VBC/${year}/0001`);
    });
    it('hands out unique numbers to concurrent registrations', async () => {
        const numbers = await Promise.all(Array.from({ length: 50 }, () => generateRaNumber('c1')));
        expect(new Set(numbers).size).toBe(50);
    });
    it('rejects an unknown church with a 400', async () => {
        await expect(generateRaNumber('nope')).rejects.toMatchObject({ statusCode: 400 });
    });
});
