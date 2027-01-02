import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';
import { total } from './helpers/fees.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));
vi.mock('../src/services/bachs.service.js', async (orig) => ({
    ...(await orig<typeof import('../src/services/bachs.service.js')>()),
    createCheckout: vi.fn(),
    getCheckout: vi.fn(),
}));

const bachs = await import('../src/services/bachs.service.js');
const ctrl = await import('../src/controllers/payment.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const createCheckout = vi.mocked(bachs.createCheckout);
const getCheckout = vi.mocked(bachs.getCheckout);
const SECRET = 'whsec_unit_test_secret';

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.post('/dues/:id', ctrl.startFor('DUES'));
    app.post('/registrations/:id', ctrl.startFor('REGISTRATION'));
    app.post('/teams/:id', ctrl.startFor('TEAM'));
    app.get('/status', ctrl.getStatus);
    app.use(errorHandler);
    return app;
};
const hook = () => {
    const app = express();
    app.post('/hook', express.raw({ type: '*/*' }), ctrl.bachsWebhook);
    app.use(errorHandler);
    return app;
};
/** A delivery signed the way Bachs signs it. */
const deliver = (event: object, opts: { secret?: string; ageSeconds?: number } = {}) => {
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000) - (opts.ageSeconds ?? 0);
    const sig = createHmac('sha256', opts.secret ?? SECRET)
        .update(`${t}.${body}`)
        .digest('hex');
    return request(hook())
        .post('/hook')
        .set('Content-Type', 'application/json')
        .set('X-Bachs-Timestamp', String(t))
        .set('X-Bachs-Signature-V2', `t=${t},v1=${sig}`)
        .send(body);
};
const succeeded = (id: string, payment: { id: string; checkoutId: string }, extra: object = {}) => ({
    id,
    type: 'collection.succeeded',
    created_at: new Date().toISOString(),
    organization_id: 'acct_x',
    data: { checkout_id: payment.checkoutId, reference: payment.id, charge_id: 'ch_1', status: 'SUCCEEDED', ...extra },
});

const admin1 = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };
const admin2 = { id: 'ca2', role: 'CHURCH_ADMIN', churchId: 'c2' };
const ada = { id: 'u1', role: 'RA', churchId: 'c1' };
const bola = { id: 'u2', role: 'RA', churchId: 'c1' };

let n = 0;
beforeEach(() => {
    n = 0;
    createCheckout.mockReset();
    getCheckout.mockReset();
    createCheckout.mockImplementation(async (i) => ({
        checkout_id: `chk_${++n}`,
        checkout_url: `https://checkout.example/c/${n}`,
        status: 'open',
        reference: i.reference,
        amount: i.amount,
        currency: i.currency,
    }));
    db = createFakeSupabase({
        churches: [
            { id: 'c1', name: 'Alpha' },
            { id: 'c2', name: 'Beta' },
        ],
        users: [
            {
                id: 'u1',
                firstName: 'Ada',
                lastName: 'A',
                raNumber: 'RA/1',
                churchId: 'c1',
                status: 'ACTIVE',
                role: 'RA',
            },
            {
                id: 'u2',
                firstName: 'Bola',
                lastName: 'B',
                raNumber: 'RA/2',
                churchId: 'c1',
                status: 'ACTIVE',
                role: 'RA',
            },
        ],
        dues_years: [{ id: 'y1', year: 2027, amount: 50000 }],
        church_dues: [
            {
                id: 'd1',
                duesYearId: 'y1',
                churchId: 'c1',
                amountDue: 50000,
                amountPaid: 20000,
                paymentStatus: 'PENDING',
            },
        ],
        dues_payments: [],
        programmes: [
            { id: 'p1', title: 'Camp', status: 'PUBLISHED', fee: 3000, entryMode: 'INDIVIDUAL' },
            { id: 'p2', title: 'Parade', status: 'PUBLISHED', fee: 10000, entryMode: 'TEAM' },
            { id: 'p3', title: 'Love feast', status: 'PUBLISHED', fee: null, entryMode: 'INDIVIDUAL' },
        ],
        programme_registrations: [
            { id: 'r1', programmeId: 'p1', userId: 'u1', paymentStatus: 'PENDING', amountPaid: 0 },
            { id: 'r2', programmeId: 'p3', userId: 'u1', paymentStatus: 'NOT_REQUIRED', amountPaid: 0 },
            { id: 'r3', programmeId: 'p2', userId: 'u1', teamId: 't1', paymentStatus: 'PENDING', amountPaid: 0 },
        ],
        programme_teams: [
            { id: 't1', programmeId: 'p2', churchId: 'c1', name: 'Alpha', paymentStatus: 'PENDING', amountPaid: 0 },
        ],
        online_payments: [],
        payment_events: [],
    });
});

const start = async (path: string, who = admin1) => request(as(who)).post(path);
const row = () => db.tables.online_payments[0];

describe('starting an online payment', () => {
    it('charges what is still owed (decided by the server) and returns the checkout address', async () => {
        const res = await start('/dues/d1');
        expect(res.status).toBe(201);
        expect(res.body.data.checkoutUrl).toBe('https://checkout.example/c/1');
        expect(res.body.data.amount).toBe(30000);
        expect(createCheckout).toHaveBeenCalledWith(
            expect.objectContaining({ amount: total(30000), currency: 'NGN', reference: row().id }),
        );
        expect(row()).toMatchObject({ purpose: 'DUES', status: 'PENDING', checkoutId: 'chk_1', payerId: 'ca1' });
        expect(row().idempotencyKey).toBe(`ogba-checkout-${row().id}`);
    });
    it('keeps churches apart: another church admin and members cannot pay a church’s dues', async () => {
        expect((await start('/dues/d1', admin2)).status).toBe(403);
        expect((await start('/dues/d1', ada)).status).toBe(403);
        expect(createCheckout).not.toHaveBeenCalled();
    });
    it('a member pays their own fee; a church admin pays for their church’s member; not other members', async () => {
        expect((await start('/registrations/r1', ada)).status).toBe(201);
        expect((await start('/registrations/r1', admin1)).status).toBe(201);
        expect((await start('/registrations/r1', bola)).status).toBe(403);
        expect((await start('/registrations/r1', admin2)).status).toBe(403);
    });
    it('refuses free programmes, team events paid per member, and paying nothing', async () => {
        expect((await start('/registrations/r2', ada)).status).toBe(400);
        expect((await start('/registrations/r3', ada)).status).toBe(400);
        db.tables.church_dues[0].amountPaid = 50000;
        expect((await start('/dues/d1')).status).toBe(400);
    });
    it('team fees are paid by that church’s admin', async () => {
        expect((await start('/teams/t1', admin2)).status).toBe(403);
        const res = await start('/teams/t1');
        expect(res.status).toBe(201);
        expect(res.body.data.amount).toBe(10000);
    });
});

describe('Bachs webhook', () => {
    const paid = (amount = total(30000), status = 'completed') =>
        getCheckout.mockImplementation(async (id) => ({
            checkout_id: id,
            checkout_url: '',
            status,
            reference: row().id,
            amount,
            currency: 'NGN',
        }));

    it('rejects a delivery with a bad signature, or a stale one, before reading it', async () => {
        await start('/dues/d1');
        const ev = succeeded('evt_1', row() as never);
        expect((await deliver(ev, { secret: 'wrong-secret-value' })).status).toBe(400);
        expect((await deliver(ev, { ageSeconds: 3600 })).status).toBe(400);
        expect(db.tables.church_dues[0].amountPaid).toBe(20000);
    });
    it('settles the dues once the checkout is confirmed complete for the right amount', async () => {
        await start('/dues/d1');
        paid();
        const res = await deliver(succeeded('evt_1', row() as never));
        expect(res.status).toBe(200);
        expect(db.tables.church_dues[0]).toMatchObject({ amountPaid: 50000, paymentStatus: 'PAID' });
        expect(db.tables.dues_payments).toHaveLength(1);
        expect(db.tables.dues_payments[0]).toMatchObject({ amount: 30000, recordedBy: 'ca1' });
        expect(row()).toMatchObject({ status: 'PAID', chargeId: 'ch_1' });
    });
    it('records the charge id whichever event arrives first (checkout.completed nests it under charge)', async () => {
        await start('/dues/d1');
        paid();
        const ev = {
            ...succeeded('evt_1', row() as never),
            type: 'checkout.completed',
            data: { checkout_id: row().checkoutId, reference: row().id, charge: { id: 'ch_nested' } },
        };
        await deliver(ev);
        expect(row()).toMatchObject({ status: 'PAID', chargeId: 'ch_nested' });
    });
    it('applies a payment once however it is delivered: same event twice, or checkout.completed after collection.succeeded', async () => {
        await start('/dues/d1');
        paid();
        await deliver(succeeded('evt_1', row() as never));
        await deliver(succeeded('evt_1', row() as never));
        await deliver({ ...succeeded('evt_2', row() as never), type: 'checkout.completed' });
        expect(db.tables.church_dues[0].amountPaid).toBe(50000);
        expect(db.tables.dues_payments).toHaveLength(1);
    });
    it('does not trust the event: a payment is held for review when Bachs reports a different amount', async () => {
        await start('/dues/d1');
        paid('100.00');
        const res = await deliver(succeeded('evt_1', row() as never, { amount: total(30000) }));
        expect(res.status).toBe(200);
        expect(db.tables.church_dues[0].amountPaid).toBe(20000);
        expect(row()).toMatchObject({ status: 'REVIEW' });
        expect(row().reviewReason).toMatch(new RegExp(`expected ${total(30000)}`));
    });
    it('asks Bachs to deliver again (5xx) while the checkout is not yet completed, then settles on redelivery', async () => {
        await start('/dues/d1');
        paid(total(30000), 'open');
        expect((await deliver(succeeded('evt_1', row() as never))).status).toBeGreaterThanOrEqual(500);
        expect(row().status).toBe('PENDING');
        expect(db.tables.payment_events).toHaveLength(0);
        paid();
        expect((await deliver(succeeded('evt_1', row() as never))).status).toBe(200);
        expect(row().status).toBe('PAID');
    });
    it('a payment that arrives after the balance was already cleared is held for refund, not double counted', async () => {
        await start('/dues/d1');
        db.tables.church_dues[0].amountPaid = 50000; // cleared meanwhile, e.g. an officer recorded cash
        paid();
        await deliver(succeeded('evt_1', row() as never));
        expect(db.tables.church_dues[0].amountPaid).toBe(50000);
        expect(db.tables.dues_payments).toHaveLength(0);
        expect(row()).toMatchObject({ status: 'REVIEW' });
    });
    it('settles an individual registration', async () => {
        await start('/registrations/r1', ada);
        getCheckout.mockImplementation(async (id) => ({
            checkout_id: id,
            checkout_url: '',
            status: 'completed',
            reference: row().id,
            amount: total(3000),
            currency: 'NGN',
        }));
        await deliver(succeeded('evt_1', row() as never));
        expect(db.tables.programme_registrations[0]).toMatchObject({ amountPaid: 3000, paymentStatus: 'PAID' });
    });
    it('settles a team fee onto the team and every member row', async () => {
        await start('/teams/t1');
        getCheckout.mockImplementation(async (id) => ({
            checkout_id: id,
            checkout_url: '',
            status: 'completed',
            reference: row().id,
            amount: total(10000),
            currency: 'NGN',
        }));
        await deliver(succeeded('evt_1', row() as never));
        expect(db.tables.programme_teams[0]).toMatchObject({ amountPaid: 10000, paymentStatus: 'PAID' });
        expect(db.tables.programme_registrations.find((r) => r.id === 'r3')?.paymentStatus).toBe('PAID');
    });
    it('ignores events for payments it does not know, and records them so they are not retried', async () => {
        const res = await deliver({
            id: 'evt_9',
            type: 'collection.succeeded',
            created_at: new Date().toISOString(),
            organization_id: 'a',
            data: { checkout_id: 'chk_zzz', reference: 'not-ours' },
        });
        expect(res.status).toBe(200);
        expect(getCheckout).not.toHaveBeenCalled();
        expect(db.tables.payment_events).toHaveLength(1);
    });
    it('marks an expired checkout, which a later payment can still settle', async () => {
        await start('/dues/d1');
        await deliver({ ...succeeded('evt_1', row() as never), type: 'checkout.expired' });
        expect(row().status).toBe('EXPIRED');
        paid();
        await deliver(succeeded('evt_2', row() as never));
        expect(row().status).toBe('PAID');
        expect(db.tables.church_dues[0].amountPaid).toBe(50000);
    });
});

describe('payment status for the return page', () => {
    it('reports our record, to the payer and their church only', async () => {
        await start('/dues/d1');
        const ok = await request(as(admin1)).get('/status').query({ checkoutId: 'chk_1' });
        expect(ok.body.data).toMatchObject({ status: 'PENDING', purpose: 'DUES', amount: 30000 });
        expect((await request(as(admin2)).get('/status').query({ checkoutId: 'chk_1' })).status).toBe(403);
        expect((await request(as(admin1)).get('/status').query({ checkoutId: 'nope' })).status).toBe(404);
    });
});
