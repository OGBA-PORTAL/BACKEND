import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));

const { login, logout } = await import('../src/controllers/auth.controller.js');
const { changeMyPassword } = await import('../src/controllers/account.controller.js');
const { protect } = await import('../src/middleware/authMiddleware.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const build = () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.post('/login', login);
    app.get('/logout', logout);
    app.get('/me', protect, (req, res) => res.json({ id: req.user.id }));
    app.post('/thing', protect, (_req, res) => res.json({ done: true }));
    app.patch('/password', protect, changeMyPassword);
    app.use(errorHandler);
    return app;
};
const cookieOf = (res: request.Response) =>
    String((res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('sid='))).split(';')[0];

beforeEach(async () => {
    db = createFakeSupabase({
        users: [
            {
                id: 'u1',
                raNumber: 'RA/OGBA/AAA/2026/0001',
                role: 'RA',
                status: 'ACTIVE',
                firstName: 'Ada',
                lastName: 'Obi',
                password: await bcrypt.hash('right-pass-1', 4),
                passwordChangedAt: null,
                mustChangePassword: false,
            },
        ],
        sessions: [],
        audit_logs: [],
    });
});

const signIn = async (app: express.Express, password = 'right-pass-1') =>
    request(app).post('/login').send({ raNumber: 'RA/OGBA/AAA/2026/0001', password });

describe('server-side sessions', () => {
    it('login sets an httpOnly cookie that holds an opaque id, and stores only its hash', async () => {
        const app = build();
        const res = await signIn(app);
        expect(res.status).toBe(200);
        const raw = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('sid='))!;
        expect(raw).toMatch(/HttpOnly/i);
        expect(raw).toMatch(/SameSite=Lax/i);
        const token = raw.split(';')[0].slice(4);
        expect(token.split('.')).toHaveLength(1); // not a JWT
        expect(JSON.stringify(db.tables.sessions)).not.toContain(token);
        expect(res.body.data.user.password).toBeUndefined();
        expect(res.body.data.user.lockedUntil).toBeUndefined();
        expect((await request(app).get('/me').set('Cookie', cookieOf(res))).body.id).toBe('u1');
    });

    it('a cookie-authenticated write needs the portal header (other sites cannot add it)', async () => {
        const app = build();
        const cookie = cookieOf(await signIn(app));
        expect((await request(app).post('/thing').set('Cookie', cookie)).status).toBe(403);
        expect(
            (await request(app).post('/thing').set('Cookie', cookie).set('X-Requested-With', 'ogba-portal')).status,
        ).toBe(200);
    });

    it('a Bearer header still works without the portal header, and wins over a cookie', async () => {
        const app = build();
        const res = await signIn(app);
        const cookie = cookieOf(res);
        const { signToken } = await import('../src/services/token.service.js');
        const legacy = await request(app)
            .post('/thing')
            .set('Authorization', `Bearer ${signToken('u1')}`);
        expect(legacy.status).toBe(200);
        expect(
            (
                await request(app)
                    .post('/thing')
                    .set('Cookie', cookie)
                    .set('Authorization', `Bearer ${signToken('u1')}`)
            ).status,
        ).toBe(200);
    });

    it('logging out ends the session on the server, so a copied cookie stops working', async () => {
        const app = build();
        const cookie = cookieOf(await signIn(app));
        expect((await request(app).get('/logout').set('Cookie', cookie)).status).toBe(200);
        expect((await request(app).get('/me').set('Cookie', cookie)).status).toBe(401);
    });

    it('expired and idle sessions are refused', async () => {
        const app = build();
        const cookie = cookieOf(await signIn(app));
        db.tables.sessions[0].lastUsedAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
        expect((await request(app).get('/me').set('Cookie', cookie)).status).toBe(401);
        db.tables.sessions[0].lastUsedAt = new Date().toISOString();
        db.tables.sessions[0].expiresAt = new Date(Date.now() - 1000).toISOString();
        expect((await request(app).get('/me').set('Cookie', cookie)).status).toBe(401);
    });

    it('changing the password signs every other browser out and keeps this one in', async () => {
        const app = build();
        const first = cookieOf(await signIn(app));
        const second = cookieOf(await signIn(app));
        const res = await request(app)
            .patch('/password')
            .set('Cookie', second)
            .set('X-Requested-With', 'ogba-portal')
            .send({ currentPassword: 'right-pass-1', newPassword: 'brand-new-pass-9' });
        expect(res.status).toBe(200);
        const fresh = cookieOf(res);
        expect((await request(app).get('/me').set('Cookie', first)).status).toBe(401);
        expect((await request(app).get('/me').set('Cookie', second)).status).toBe(401);
        expect((await request(app).get('/me').set('Cookie', fresh)).status).toBe(200);
    });

    it('a suspended account loses access at once', async () => {
        const app = build();
        const cookie = cookieOf(await signIn(app));
        db.tables.users[0].status = 'SUSPENDED';
        expect((await request(app).get('/me').set('Cookie', cookie)).status).toBe(401);
    });
});

describe('login lockout', () => {
    it('five wrong passwords lock the account, even for the right password, and say how long', async () => {
        const app = build();
        for (let i = 0; i < 5; i++) expect((await signIn(app, 'wrong')).status).toBe(401);
        const locked = await signIn(app, 'right-pass-1');
        expect(locked.status).toBe(429);
        expect(locked.body.message).toMatch(/15 minutes/);
        expect(db.tables.audit_logs.some((l) => l.action === 'ACCOUNT_LOCKED')).toBe(true);
        expect(db.tables.sessions).toHaveLength(0);
    });

    it('a right password clears the count; ignoring a lock and failing again earns a longer one', async () => {
        const app = build();
        for (let i = 0; i < 5; i++) await signIn(app, 'wrong');
        db.tables.users[0].lockedUntil = new Date(Date.now() - 1000).toISOString(); // the 15 minutes pass
        expect((await signIn(app)).status).toBe(200);
        expect(db.tables.users[0].failedLoginCount).toBe(0);

        for (let i = 0; i < 5; i++) await signIn(app, 'wrong'); // locked for 15 again
        db.tables.users[0].lockedUntil = new Date(Date.now() - 1000).toISOString();
        for (let i = 0; i < 5; i++) await signIn(app, 'wrong'); // five more without a success: second round
        const locked = await signIn(app);
        expect(locked.status).toBe(429);
        expect(locked.body.message).toMatch(/60 minutes/);
    });

    it('unknown RA numbers still just fail with the same message', async () => {
        const res = await request(build()).post('/login').send({ raNumber: 'nobody', password: 'whatever12' });
        expect(res.status).toBe(401);
        expect(res.body.message).toBe('Incorrect RA Number or password');
    });
});
