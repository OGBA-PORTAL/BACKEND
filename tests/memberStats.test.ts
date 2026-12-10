import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { getUserStats } = await import('../src/controllers/user.controller.js');
const { tally } = await import('../src/services/memberStats.service.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.get('/stats', getUserStats);
    app.use(errorHandler);
    return app;
};
const u = (id: string, churchId: string | null, role: string, status = 'ACTIVE') => ({ id, churchId, role, status });

beforeEach(() => {
    db = createFakeSupabase({
        users: [
            u('1', 'c1', 'RA'),
            u('2', 'c1', 'RA', 'SUSPENDED'),
            u('3', 'c1', 'CHURCH_ADMIN'),
            u('4', 'c2', 'RA', 'PENDING_ACTIVATION'),
            u('5', null, 'SYSTEM_ADMIN'),
        ],
    });
});

describe('member stats', () => {
    it('tallies by role, status and church', () => {
        const t = tally([u('1', 'c1', 'RA'), u('2', 'c1', 'RA', 'SUSPENDED'), u('3', 'c1', 'CHURCH_ADMIN')]);
        expect(t.total).toBe(3);
        expect(t.byChurch[0]).toMatchObject({
            churchId: 'c1',
            total: 3,
            ra: 2,
            churchAdmins: 1,
            active: 2,
            suspended: 1,
            raActive: 1,
            raSuspended: 1,
        });
    });
    it('a church admin only counts their own church', async () => {
        const res = await request(as({ id: 'x', role: 'CHURCH_ADMIN', churchId: 'c1' })).get('/stats');
        expect(res.body.data.total).toBe(3);
        expect(res.body.data.byChurch).toHaveLength(1);
    });
    it('an officer counts everyone except system admins; a system admin counts all', async () => {
        expect((await request(as({ id: 'x', role: 'ASSOCIATION_OFFICER' })).get('/stats')).body.data.total).toBe(4);
        expect((await request(as({ id: 'x', role: 'SYSTEM_ADMIN' })).get('/stats')).body.data.total).toBe(5);
    });
});
