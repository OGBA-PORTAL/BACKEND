import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));

const ctrl = await import('../src/controllers/invite.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { validate } = await import('../src/middleware/validate.js');
const { selfRegisterBody } = await import('../src/validation/schemas.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = testUser({ id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' });
    next();
});
app.get('/mine', ctrl.getMyInvite);
app.post('/mine', ctrl.rotateMyInvite);
app.delete('/mine', ctrl.revokeMyInvite);
app.get('/:token', ctrl.previewInvite);
app.post('/:token/register', validate({ body: selfRegisterBody }), ctrl.selfRegisterHandler);
app.use(errorHandler);

beforeEach(() => {
    db = createFakeSupabase({
        churches: [{ id: 'c1', code: 'AAA', name: 'Alpha Baptist' }],
        users: [{ id: 'old', firstName: 'Ada', lastName: 'Obi', churchId: 'c1' }],
        church_invites: [],
        audit_logs: [],
    });
});

describe('church invite links', () => {
    it('rotating replaces the old link, which then stops working', async () => {
        const a = (await request(app).post('/mine')).body.data.token;
        const b = (await request(app).post('/mine')).body.data.token;
        expect(a).not.toBe(b);
        expect((await request(app).get('/mine')).body.data.token).toBe(b);
        expect((await request(app).get(`/${a}`)).status).toBe(404);
        expect((await request(app).get(`/${b}`)).body.data.churchName).toBe('Alpha Baptist');
    });
    it('revoking kills the link', async () => {
        const t = (await request(app).post('/mine')).body.data.token;
        expect((await request(app).delete('/mine')).status).toBe(204);
        expect((await request(app).get(`/${t}`)).status).toBe(404);
    });
    it('self-registration creates a PENDING member with an RA number, never an active one', async () => {
        const t = (await request(app).post('/mine')).body.data.token;
        const res = await request(app)
            .post(`/${t}/register`)
            .send({ firstName: 'Tunde', lastName: 'Bello', password: 'secret12' });
        expect(res.status).toBe(201);
        expect(res.body.data.raNumber).toMatch(/^RA\/OGBA\/AAA\/\d{4}\/0001$/);
        expect(db.tables.users.find((u) => u.firstName === 'Tunde')).toMatchObject({
            status: 'PENDING_ACTIVATION',
            role: 'RA',
            churchId: 'c1',
        });
    });
    it('rejects duplicates, bad tokens and weak passwords', async () => {
        const t = (await request(app).post('/mine')).body.data.token;
        expect(
            (
                await request(app)
                    .post(`/${t}/register`)
                    .send({ firstName: 'obi', lastName: 'ADA', password: 'secret12' })
            ).status,
        ).toBe(409);
        expect(
            (await request(app).post('/nope/register').send({ firstName: 'A', lastName: 'B', password: 'secret12' }))
                .status,
        ).toBe(404);
        expect(
            (await request(app).post(`/${t}/register`).send({ firstName: 'A', lastName: 'B', password: '123' })).status,
        ).toBe(400);
    });
});
