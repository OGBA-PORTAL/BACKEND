import express from 'express';
import bcrypt from 'bcrypt';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));

const { registerMembersHandler } = await import('../src/controllers/user.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { validate } = await import('../src/middleware/validate.js');
const { registerMembersBody } = await import('../src/validation/schemas.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.post('/members', validate({ body: registerMembersBody }), registerMembersHandler);
    app.use(errorHandler);
    return app;
};
const admin = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };

beforeEach(() => {
    db = createFakeSupabase({
        churches: [
            { id: 'c1', code: 'AAA' },
            { id: 'c2', code: 'BBB' },
        ],
        ranks: [
            { id: 'r1', name: 'Assistant Intern', level: 1 },
            { id: 'r2', name: 'Intern', level: 2 },
        ],
        users: [{ id: 'old', firstName: 'Ada', lastName: 'Obi', churchId: 'c1', raNumber: 'x' }],
        audit_logs: [],
    });
});

describe('POST /users/members', () => {
    it('registers members ACTIVE with their current rank and a one-time temp password', async () => {
        const res = await request(as(admin))
            .post('/members')
            .send({
                members: [
                    { firstName: 'Tunde', lastName: 'Bello', rank: 'intern' },
                    { firstName: 'Kemi', lastName: 'Ade' },
                ],
            });
        expect(res.status).toBe(201);
        const [a, b] = res.body.data.rows;
        expect(a).toMatchObject({ status: 'created', rankName: 'Intern' });
        expect(a.raNumber).toMatch(/^RA\/OGBA\/AAA\/\d{4}\/0001$/);
        expect(b.raNumber).toMatch(/0002$/);
        const saved = db.tables.users.find((u) => u.raNumber === a.raNumber)!;
        expect(saved).toMatchObject({
            status: 'ACTIVE',
            role: 'RA',
            churchId: 'c1',
            rankId: 'r2',
            mustChangePassword: true,
        });
        expect(saved.password).not.toBe(a.tempPassword);
        expect(await bcrypt.compare(a.tempPassword, saved.password)).toBe(true);
    });
    it('a chosen password is used and not forced to change; others still get a temporary one', async () => {
        const res = await request(as(admin))
            .post('/members')
            .send({
                members: [
                    { firstName: 'Tunde', lastName: 'Bello', password: 'lion12345' },
                    { firstName: 'Kemi', lastName: 'Ade', password: '' },
                ],
            });
        expect(res.status).toBe(201);
        const [a, b] = res.body.data.rows;
        const chosen = db.tables.users.find((u) => u.raNumber === a.raNumber)!;
        expect(a.chosenPassword).toBe(true);
        expect(await bcrypt.compare('lion12345', chosen.password)).toBe(true);
        expect(chosen.mustChangePassword).toBe(false);
        const generated = db.tables.users.find((u) => u.raNumber === b.raNumber)!;
        expect(b.chosenPassword).toBe(false);
        expect(generated.mustChangePassword).toBe(true);
    });
    it('rejects a chosen password shorter than 6 characters', async () => {
        const res = await request(as(admin))
            .post('/members')
            .send({ members: [{ firstName: 'Tunde', lastName: 'Bello', password: 'abc' }] });
        expect(res.status).toBe(400);
        expect(db.tables.users).toHaveLength(1);
    });
    it('a church admin can only register into their own church', async () => {
        await request(as(admin))
            .post('/members')
            .send({ churchId: 'c2', members: [{ firstName: 'Tunde', lastName: 'Bello' }] });
        expect(db.tables.users.find((u) => u.firstName === 'Tunde')!.churchId).toBe('c1');
    });
    it('dry run previews problems and creates nothing', async () => {
        const res = await request(as(admin))
            .post('/members')
            .send({
                dryRun: true,
                members: [
                    { firstName: 'Obi', lastName: 'Ada' }, // reversed duplicate of an existing member
                    { firstName: 'Tunde', lastName: 'Bello', rank: 'Admiral' }, // unknown rank
                    { firstName: 'Kemi', lastName: 'Ade' },
                    { firstName: 'kemi', lastName: 'ADE' }, // duplicate inside the list
                ],
            });
        expect(res.status).toBe(200);
        expect(res.body.data.rows.map((r: { status: string }) => r.status)).toEqual([
            'duplicate',
            'invalid',
            'valid',
            'duplicate',
        ]);
        expect(res.body.data.summary).toEqual({ total: 4, ok: 1, problems: 3 });
        expect(db.tables.users).toHaveLength(1);
    });
    it('skips problem rows but still creates the good ones', async () => {
        const res = await request(as(admin))
            .post('/members')
            .send({
                members: [
                    { firstName: 'Ada', lastName: 'Obi' },
                    { firstName: 'Kemi', lastName: 'Ade' },
                ],
            });
        expect(res.body.data.rows.map((r: { status: string }) => r.status)).toEqual(['duplicate', 'created']);
        expect(db.tables.users).toHaveLength(2);
    });
    it('handles a 200-row batch with unique numbers', async () => {
        const members = Array.from({ length: 200 }, (_, i) => ({ firstName: `First${i}`, lastName: `Last${i}` }));
        const res = await request(as(admin)).post('/members').send({ members });
        expect(res.status).toBe(201);
        expect(new Set(res.body.data.rows.map((r: { raNumber: string }) => r.raNumber)).size).toBe(200);
    }, 30000);
    it('rejects empty and oversized batches', async () => {
        expect((await request(as(admin)).post('/members').send({ members: [] })).status).toBe(400);
        const big = Array.from({ length: 301 }, (_, i) => ({ firstName: `F${i}`, lastName: `L${i}` }));
        expect((await request(as(admin)).post('/members').send({ members: big })).status).toBe(400);
    });
    it('officers must choose a church', async () => {
        const res = await request(as({ id: 'o', role: 'ASSOCIATION_OFFICER' }))
            .post('/members')
            .send({ members: [{ firstName: 'A', lastName: 'B' }] });
        expect(res.status).toBe(400);
    });
});
