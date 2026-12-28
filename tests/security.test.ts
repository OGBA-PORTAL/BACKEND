import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));

const { signup } = await import('../src/controllers/auth.controller.js');
const { changeMyPassword } = await import('../src/controllers/account.controller.js');
const { forceResetPassword } = await import('../src/controllers/user.controller.js');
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

describe('P7: first-login password change', () => {
    const build = () => {
        const app = express();
        app.get('/api/users/me', protect, (_req, res) => res.json({ ok: true }));
        app.patch('/api/users/me/password', protect, (_req, res) => res.json({ ok: true }));
        app.get('/api/exams', protect, (_req, res) => res.json({ ok: true }));
        app.use(errorHandler);
        return app;
    };
    const token = () => `Bearer ${jwt.sign({ id: 'u1' }, secret)}`;

    it('blocks everything except changing the password while the temporary one is in use', async () => {
        db.tables.users[0].mustChangePassword = true;
        const app = build();
        const blocked = await request(app).get('/api/exams').set('Authorization', token());
        expect(blocked.status).toBe(403);
        expect(blocked.body.message).toContain('PASSWORD_CHANGE_REQUIRED');
        expect((await request(app).get('/api/users/me').set('Authorization', token())).status).toBe(200);
        expect((await request(app).patch('/api/users/me/password').set('Authorization', token())).status).toBe(200);
    });
    it('clears the flag when the member sets their own password; an admin reset sets it again', async () => {
        db.tables.users[0].mustChangePassword = true;
        await request(asUser({ id: 'u1', role: 'RA' }))
            .patch('/password')
            .send({ currentPassword: 'oldpass1', newPassword: 'newpass22' });
        expect(db.tables.users[0].mustChangePassword).toBe(false);
        await request(asUser({ id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' }))
            .patch('/users/u2/reset')
            .send({ newPassword: 'brandnew1' });
        expect(db.tables.users[1].mustChangePassword).toBe(true);
    });
    it('executives need 10+ characters, children only 8', async () => {
        const officer = asUser({ id: 'o9', role: 'ASSOCIATION_OFFICER' });
        db.tables.users.push({ id: 'ca9', role: 'CHURCH_ADMIN', churchId: 'c1', password: 'x' });
        expect((await request(officer).patch('/users/ca9/reset').send({ newPassword: 'short1234' })).status).toBe(400);
        expect((await request(officer).patch('/users/ca9/reset').send({ newPassword: 'long-enough-1' })).status).toBe(
            200,
        );
        const church = asUser({ id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' });
        expect((await request(church).patch('/users/u2/reset').send({ newPassword: 'abcdefgh' })).status).toBe(200);
        expect((await request(church).patch('/users/u2/reset').send({ newPassword: 'abcdefg' })).status).toBe(400);
    });
    it('an admin can set a password the member keeps (no forced change)', async () => {
        await request(asUser({ id: 'a1', role: 'CHURCH_ADMIN', churchId: 'c1' }))
            .patch('/users/u2/reset')
            .send({ newPassword: 'brandnew1', mustChange: false });
        expect(db.tables.users[1].mustChangePassword).toBe(false);
    });
});

describe('log masking', async () => {
    const { maskUrl } = await import('../src/utils/logMask.js');
    it('hides invite tokens and checkout ids from access logs', () => {
        expect(maskUrl('/api/org-invites/abc123secret/register')).toBe('/api/org-invites/***/register');
        expect(maskUrl('/api/invites/tok_999')).toBe('/api/invites/***');
        expect(maskUrl('/api/payments/status?checkoutId=chk_1&x=2')).toBe('/api/payments/status?checkoutId=***&x=2');
        expect(maskUrl('/api/exams')).toBe('/api/exams');
    });
});
