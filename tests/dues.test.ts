import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const ctrl = await import('../src/controllers/dues.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { validate } = await import('../src/middleware/validate.js');
const v = await import('../src/validation/schemas.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.get('/', ctrl.listDues);
    app.post('/', validate({ body: v.createDuesYearBody }), ctrl.createDuesYear);
    app.put('/:id/amounts', validate({ body: v.setDuesAmountsBody }), ctrl.setAmounts);
    app.get('/:id', ctrl.getDuesYear);
    app.patch('/rows/:rowId', validate({ body: v.adjustDuesBody }), ctrl.adjustDues);
    app.post('/rows/:rowId/payments', validate({ body: v.duesPaymentBody }), ctrl.recordDuesPayment);
    app.use(errorHandler);
    return app;
};
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const admin1 = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };

beforeEach(() => {
    db = createFakeSupabase({
        churches: [
            { id: 'c1', name: 'Alpha' },
            { id: 'c2', name: 'Beta' },
        ],
        dues_years: [],
        church_dues: [],
        dues_payments: [],
    });
});

const setup = async () => {
    await request(as(officer))
        .post('/')
        .send({
            year: 2027,
            amounts: [
                { churchId: 'c1', amount: 50000 },
                { churchId: 'c2', amount: 30000 },
            ],
        });
    return db.tables.church_dues;
};

describe('annual dues', () => {
    it('each church gets the amount the admin gave it', async () => {
        const rows = await setup();
        expect(rows).toHaveLength(2);
        expect(rows.find((r) => r.churchId === 'c1')!.amountDue).toBe(50000);
        expect(rows.find((r) => r.churchId === 'c2')!.amountDue).toBe(30000);
        expect(rows.every((r) => r.paymentStatus === 'PENDING')).toBe(true);
    });
    it('a church left out has no amount, and is listed as not set', async () => {
        await request(as(officer))
            .post('/')
            .send({ year: 2027, amounts: [{ churchId: 'c1', amount: 50000 }] });
        expect(db.tables.church_dues).toHaveLength(1);
        const res = await request(as(officer)).get(`/${db.tables.dues_years[0].id}`);
        const beta = res.body.data.churches.find((c: { churchId: string }) => c.churchId === 'c2');
        expect(beta).toMatchObject({ id: null, amountDue: null });
        expect(res.body.data.totals).toMatchObject({ churches: 1, notSet: 1, expected: 50000 });
        const mine = await request(as({ id: 'cb', role: 'CHURCH_ADMIN', churchId: 'c2' })).get(
            `/${db.tables.dues_years[0].id}`,
        );
        expect(mine.status).toBe(200);
        expect(mine.body.data.myDues).toBeNull();
    });
    it('amounts can be set later and changed, keeping what was already paid', async () => {
        await request(as(officer))
            .post('/')
            .send({ year: 2027, amounts: [{ churchId: 'c1', amount: 50000 }] });
        const year = db.tables.dues_years[0].id;
        await request(as(officer)).post(`/rows/${db.tables.church_dues[0].id}/payments`).send({ amount: 20000 });
        const res = await request(as(officer))
            .put(`/${year}/amounts`)
            .send({
                amounts: [
                    { churchId: 'c1', amount: 20000 },
                    { churchId: 'c2', amount: 40000 },
                ],
            });
        expect(res.body.data).toEqual({ created: 1, changed: 1 });
        const c1 = db.tables.church_dues.find((r) => r.churchId === 'c1')!;
        expect(c1).toMatchObject({ amountDue: 20000, amountPaid: 20000, paymentStatus: 'PAID' });
        expect(db.tables.church_dues.find((r) => r.churchId === 'c2')!.amountDue).toBe(40000);
    });
    it('rejects amounts for a church that does not exist, or a negative amount', async () => {
        const bad = await request(as(officer))
            .post('/')
            .send({ year: 2027, amounts: [{ churchId: 'zz', amount: 5 }] });
        expect(bad.status).toBe(400);
        const neg = await request(as(officer))
            .post('/')
            .send({ year: 2028, amounts: [{ churchId: 'c1', amount: -5 }] });
        expect(neg.status).toBe(400);
    });
    it('a year can only be set up once, and only by the association', async () => {
        await setup();
        expect((await request(as(officer)).post('/').send({ year: 2027 })).status).toBe(409);
        expect((await request(as(officer)).post('/').send({ year: 1999 })).status).toBe(400);
    });
    it('part-payments accumulate, keep a ledger, and settle at the full amount', async () => {
        const [row] = await setup();
        await request(as(officer)).post(`/rows/${row.id}/payments`).send({ amount: 20000, note: 'transfer' });
        expect(db.tables.church_dues[0].paymentStatus).toBe('PENDING');
        const done = await request(as(officer)).post(`/rows/${row.id}/payments`).send({ amount: 30000 });
        expect(done.body.data.paymentStatus).toBe('PAID');
        expect(db.tables.church_dues[0].amountPaid).toBe(50000);
        expect(db.tables.dues_payments).toHaveLength(2);
    });
    it('rejects bad payment amounts', async () => {
        const [row] = await setup();
        expect((await request(as(officer)).post(`/rows/${row.id}/payments`).send({ amount: 0 })).status).toBe(400);
        expect((await request(as(officer)).post(`/rows/${row.id}/payments`).send({ amount: -5 })).status).toBe(400);
    });
    it('lowering what one church owes can settle it (waiver)', async () => {
        const [row] = await setup();
        await request(as(officer)).patch(`/rows/${row.id}`).send({ amountDue: 0 });
        expect(db.tables.church_dues[0].paymentStatus).toBe('PAID');
    });
    it('association sees every church with totals', async () => {
        const [row] = await setup();
        await request(as(officer)).post(`/rows/${row.id}/payments`).send({ amount: 50000 });
        const res = await request(as(officer)).get(`/${db.tables.dues_years[0].id}`);
        expect(res.body.data.churches).toHaveLength(2);
        expect(res.body.data.totals).toMatchObject({
            churches: 2,
            paid: 1,
            expected: 80000,
            collected: 50000,
            outstanding: 30000,
        });
    });
    it('a church admin sees only their own church, with its payments', async () => {
        const rows = await setup();
        const mine = rows.find((r) => r.churchId === 'c1')!;
        await request(as(officer)).post(`/rows/${mine.id}/payments`).send({ amount: 10000 });
        const year = db.tables.dues_years[0].id;
        const res = await request(as(admin1)).get(`/${year}`);
        expect(res.body.data.myDues.churchId).toBe('c1');
        expect(res.body.data.churches).toBeUndefined();
        expect(res.body.data.payments).toHaveLength(1);
        const list = await request(as(admin1)).get('/');
        expect(list.body.data.years[0].myDues.churchId).toBe('c1');
        expect(list.body.data.years[0].totals).toBeUndefined();
    });
    it('a church created after the year was set up shows as not set until the admin gives it an amount', async () => {
        await setup();
        db.tables.churches.push({ id: 'c3', name: 'Gamma' });
        const res = await request(as(officer)).get(`/${db.tables.dues_years[0].id}`);
        expect(res.body.data.churches).toHaveLength(3);
        expect(res.body.data.totals.notSet).toBe(1);
    });
});
