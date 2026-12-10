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
    await request(as(officer)).post('/').send({ year: 2027, amount: 50000 });
    return db.tables.church_dues;
};

describe('annual dues', () => {
    it('setting up a year creates one row per church at the standard amount', async () => {
        const rows = await setup();
        expect(rows).toHaveLength(2);
        expect(rows.every((r) => r.amountDue === 50000 && r.paymentStatus === 'PENDING')).toBe(true);
    });
    it('a year can only be set up once, and only by the association', async () => {
        await setup();
        expect((await request(as(officer)).post('/').send({ year: 2027, amount: 1 })).status).toBe(409);
        expect((await request(as(officer)).post('/').send({ year: 1999, amount: 1 })).status).toBe(400);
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
            expected: 100000,
            collected: 50000,
            outstanding: 50000,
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
    it('a church created after the year was set up owes it too', async () => {
        await setup();
        db.tables.churches.push({ id: 'c3', name: 'Gamma' });
        const res = await request(as(officer)).get(`/${db.tables.dues_years[0].id}`);
        expect(res.body.data.churches).toHaveLength(3);
    });
});
