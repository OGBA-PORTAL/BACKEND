import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, string>) => db.rpc(n, a) } }));

const { signup } = await import('../src/controllers/auth.controller.js');
const { changeMyPassword, forceResetPassword } = await import('../src/controllers/user.controller.js');
const { protect } = await import('../src/middleware/authMiddleware.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const secret = 'test-jwt-secret-for-unit-tests';
const asUser = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.post('/register', signup);
    app.patch('/password', changeMyPassword);
    app.patch('/users/:id/reset', forceResetPassword);
    app.use(errorHandler);
    return app;
};

beforeEach(async () => {
    db = createFakeSupabase({
        churches: [
            { id: 'c1', code: 'AAA' },
            { id: 'c2', code: 'BBB' },
        ],
        users: [
            {
                id: 'u1',
                role: 'RA',
                churchId: 'c1',
                password: await bcrypt.hash('oldpass1', 4),
                passwordChangedAt: null,
            },
            { id: 'u2', role: 'RA', churchId: 'c1', password: 'x', passwordChangedAt: null },
        ],
        notifications: [],
    });
});

describe('B4/B8: registration', () => {
    const body = { firstName: 'Ada', lastName: 'Obi', password: 'secret1', churchId: 'c1' };

    it('an association officer cannot create a System Admin (B4)', async () => {
        const res = await request(asUser({ id: 'o1', role: 'ASSOCIATION_OFFICER' }))
            .post('/register')
            .send({ ...body, role: 'SYSTEM_ADMIN' });
        expect(res.status).toBe(403);
    });
    it('a church admin cannot create elevated accounts or use another church', async () => {
        const admin = { id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' };
        expect(
            (
                await request(asUser(admin))
                    .post('/register')
                    .send({ ...body, role: 'CHURCH_ADMIN' })
            ).status,
        ).toBe(403);
        expect(
            (
                await request(asUser(admin))
                    .post('/register')
                    .send({ ...body, churchId: 'c2' })
            ).status,
        ).toBe(403);
    });
    it('does not issue a session to the admin for the new account (B8)', async () => {
        const res = await request(asUser({ id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' }))
            .post('/register')
            .send(body);
        expect(res.status).toBe(201);
        expect(res.body.token).toBeUndefined();
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(res.body.data.user.password).toBeUndefined();
        expect(res.body.data.user.role).toBe('RA');
    });
});

describe('B3: password change invalidates old sessions', () => {
    it('changing your password stamps passwordChangedAt and returns a fresh token', async () => {
        const res = await request(asUser({ id: 'u1', role: 'RA' }))
            .patch('/password')
            .send({ currentPassword: 'oldpass1', newPassword: 'newpass22' });
        expect(res.status).toBe(200);
        expect(res.body.token).toBeTruthy();
        expect(db.tables.users[0].passwordChangedAt).toBeTruthy();
    });
    it('an admin reset also stamps passwordChangedAt', async () => {
        const res = await request(asUser({ id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' }))
            .patch('/users/u2/reset')
            .send({ newPassword: 'brandnew1' });
        expect(res.status).toBe(200);
        expect(db.tables.users[1].passwordChangedAt).toBeTruthy();
    });
    it('protect() rejects a token issued before the password change', async () => {
        db.tables.users[0].passwordChangedAt = new Date().toISOString();
        const app = express();
        app.get('/me', protect, (_req, res) => res.json({ ok: true }));
        app.use(errorHandler);
        const old = jwt.sign({ id: 'u1', iat: Math.floor(Date.now() / 1000) - 3600 }, secret);
        const stale = await request(app).get('/me').set('Authorization', `Bearer ${old}`);
        expect(stale.status).toBe(401);
        const fresh = jwt.sign({ id: 'u1' }, secret);
        expect((await request(app).get('/me').set('Authorization', `Bearer ${fresh}`)).status).toBe(200);
    });
});
