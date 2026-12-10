import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { bulkUpdateStatus, updateUserStatus } = await import('../src/controllers/user.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.patch('/bulk', bulkUpdateStatus);
    app.patch('/:id/status', updateUserStatus);
    app.use(errorHandler);
    return app;
};
const admin = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };
const status = (id: string) => db.tables.users.find((u) => u.id === id)!.status;

beforeEach(() => {
    db = createFakeSupabase({
        users: [
            { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1', status: 'ACTIVE' },
            { id: 'm1', role: 'RA', churchId: 'c1', status: 'PENDING_ACTIVATION' },
            { id: 'm2', role: 'RA', churchId: 'c1', status: 'PENDING_ACTIVATION' },
            { id: 'x1', role: 'RA', churchId: 'c2', status: 'PENDING_ACTIVATION' },
            { id: 'peer', role: 'CHURCH_ADMIN', churchId: 'c1', status: 'ACTIVE' },
        ],
        notifications: [],
    });
});

describe('A1: church admins manage their own members', () => {
    it('can activate a member of their own church', async () => {
        const res = await request(as(admin)).patch('/m1/status').send({ status: 'ACTIVE' });
        expect(res.status).toBe(200);
        expect(status('m1')).toBe('ACTIVE');
    });
    it('cannot touch another church or a fellow church admin', async () => {
        expect((await request(as(admin)).patch('/x1/status').send({ status: 'ACTIVE' })).status).toBe(403);
        expect((await request(as(admin)).patch('/peer/status').send({ status: 'SUSPENDED' })).status).toBe(403);
        expect(status('x1')).toBe('PENDING_ACTIVATION');
    });
    it('bulk: activates only the chosen members inside their own church', async () => {
        const res = await request(as(admin))
            .patch('/bulk')
            .send({ status: 'ACTIVE', userIds: ['m1', 'x1', 'peer'] });
        expect(res.status).toBe(200);
        expect(status('m1')).toBe('ACTIVE');
        expect(status('m2')).toBe('PENDING_ACTIVATION'); // not selected
        expect(status('x1')).toBe('PENDING_ACTIVATION'); // other church
        expect(res.body.data.updatedCount).toBe(1);
    });
    it('bulk: ignores a churchId sent by a church admin', async () => {
        await request(as(admin)).patch('/bulk').send({ status: 'ACTIVE', churchId: 'c2' });
        expect(status('x1')).toBe('PENDING_ACTIVATION');
        expect(status('m1')).toBe('ACTIVE');
    });
});
