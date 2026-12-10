import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';
import { buildSearchFilter } from '../src/utils/search.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { getAllUsers } = await import('../src/controllers/user.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { validate } = await import('../src/middleware/validate.js');
const { listUsersQuery } = await import('../src/validation/schemas.js');

describe('buildSearchFilter', () => {
    it('builds an ilike filter across columns', () => {
        expect(buildSearchFilter('ada', ['firstName', 'raNumber'])).toBe('firstName.ilike.%ada%,raNumber.ilike.%ada%');
    });
    it('strips characters that could alter the filter expression', () => {
        const f = buildSearchFilter('a),role.eq.SYSTEM_ADMIN,(b', ['firstName'])!;
        expect(f).toBe('firstName.ilike.%a role.eq.SYSTEM_ADMIN b%');
        expect(f.split(',')).toHaveLength(1);
    });
    it('returns null for empty or non-string input', () => {
        expect(buildSearchFilter('  ', ['a'])).toBeNull();
        expect(buildSearchFilter(undefined, ['a'])).toBeNull();
        expect(buildSearchFilter('%%', ['a'])).toBeNull();
    });
});

describe('GET /users pagination', () => {
    const app = express();
    app.use((req, _res, next) => {
        req.user = testUser({ id: 'sys', role: 'SYSTEM_ADMIN' });
        next();
    });
    app.get('/users', validate({ query: listUsersQuery }), getAllUsers);
    app.use(errorHandler);

    beforeEach(() => {
        db = createFakeSupabase({
            users: Array.from({ length: 7 }, (_, i) => ({
                id: `u${i}`,
                firstName: i % 2 ? 'Ada' : 'Tunde',
                lastName: `L${i}`,
                raNumber: `RA/${i}`,
                role: 'RA',
                status: 'ACTIVE',
                churchId: i < 4 ? 'c1' : 'c2',
                createdAt: `2026-01-0${i + 1}`,
            })),
        });
    });

    it('returns everything when no page is given (backward compatible)', async () => {
        const res = await request(app).get('/users');
        expect(res.body.results).toBe(7);
        expect(res.body.meta).toBeUndefined();
    });
    it('paginates with a total', async () => {
        const res = await request(app).get('/users?page=2&pageSize=3');
        expect(res.body.results).toBe(3);
        expect(res.body.meta).toEqual({ total: 7, page: 2, pageSize: 3 });
    });
    it('filters by church and searches by name', async () => {
        expect((await request(app).get('/users?churchId=c2')).body.results).toBe(3);
        const found = await request(app).get('/users?search=ada&page=1');
        expect(found.body.meta.total).toBe(3);
    });
    it('rejects invalid query input', async () => {
        expect((await request(app).get('/users?pageSize=9999')).status).toBe(400);
        expect((await request(app).get('/users?role=GOD')).status).toBe(400);
    });
});
