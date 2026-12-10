import { describe, expect, it } from 'vitest';
import { createFakeSupabase } from './fakeSupabase.js';

describe('FakeDb', () => {
    it('filters, orders, updates and deletes', async () => {
        const db = createFakeSupabase({
            users: [
                { id: 'a', n: 2, role: 'RA' },
                { id: 'b', n: 1, role: 'RA' },
                { id: 'c', n: 3, role: 'CHURCH_ADMIN' },
            ],
        });
        const { data } = await db.from('users').select('*').eq('role', 'RA').order('n', { ascending: true });
        expect((data as { id: string }[]).map((r) => r.id)).toEqual(['b', 'a']);
        await db.from('users').update({ n: 9 }).eq('id', 'a');
        expect((await db.from('users').select('*').eq('id', 'a').single()).data).toMatchObject({ n: 9 });
        await db.from('users').delete().eq('id', 'c');
        expect((await db.from('users').select('*', { count: 'exact', head: true })).count).toBe(2);
        expect((await db.from('users').select('*').eq('id', 'zzz').single()).error).toBeTruthy();
    });
});
