import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const ctrl = await import('../src/controllers/programme.controller.js');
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
    app.get('/', ctrl.listProgrammes);
    app.post('/', validate({ body: v.createProgrammeBody }), ctrl.createProgramme);
    app.delete('/:id', ctrl.deleteProgramme);
    app.post('/:id/register', validate({ body: v.registerProgrammeBody }), ctrl.registerForProgramme);
    app.delete('/:id/registrations/:userId', ctrl.unregister);
    app.get('/:id/registrations', ctrl.listRegistrations);
    app.get('/:id/report', ctrl.programmeReport);
    app.patch('/:id/registrations/:userId/payment', validate({ body: v.recordPaymentBody }), ctrl.recordPayment);
    app.post('/:id/checkin', validate({ body: v.checkInBody }), ctrl.checkIn);
    app.post('/:id/guests', validate({ body: v.guestsBody }), ctrl.addGuests);
    app.use(errorHandler);
    return app;
};
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const admin1 = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };
const ada = { id: 'u1', role: 'RA', churchId: 'c1' };

const member = (id: string, churchId: string, extra = {}) => ({
    id,
    firstName: id,
    lastName: 'X',
    raNumber: `RA/${id}`,
    churchId,
    status: 'ACTIVE',
    role: 'RA',
    ...extra,
});
const programme = (extra = {}) => ({
    id: 'p1',
    title: 'LTC',
    status: 'PUBLISHED',
    capacity: null,
    fee: null,
    registrationDeadline: null,
    isJoint: false,
    startsAt: '2027-01-01T00:00:00Z',
    ...extra,
});

beforeEach(() => {
    db = createFakeSupabase({
        churches: [
            { id: 'c1', name: 'Alpha' },
            { id: 'c2', name: 'Beta' },
        ],
        users: [
            member('u1', 'c1'),
            member('u2', 'c1'),
            member('u3', 'c2'),
            member('sus', 'c1', { status: 'SUSPENDED' }),
        ],
        programmes: [programme(), programme({ id: 'draft', status: 'DRAFT' })],
        programme_registrations: [],
        programme_guests: [],
        audit_logs: [],
    });
});

describe('programme CRUD & visibility', () => {
    it('members never see drafts; officers do', async () => {
        expect((await request(as(ada)).get('/')).body.data.programmes.map((p: { id: string }) => p.id)).toEqual(['p1']);
        expect((await request(as(officer)).get('/')).body.results).toBe(2);
    });
    it('validates the body', async () => {
        expect((await request(as(officer)).post('/').send({ title: 'x' })).status).toBe(400);
        const bad = { title: 'Camp', startsAt: '2027-02-02T00:00:00Z', endsAt: '2027-02-01T00:00:00Z' };
        expect((await request(as(officer)).post('/').send(bad)).status).toBe(400);
        const ok = await request(as(officer))
            .post('/')
            .send({ title: 'Love Feast', type: 'LOVE_FEAST', isJoint: true });
        expect(ok.status).toBe(201);
    });
    it('cannot delete a programme that has registrations', async () => {
        await request(as(ada)).post('/p1/register').send({});
        expect((await request(as(officer)).delete('/p1')).status).toBe(409);
        expect((await request(as(officer)).delete('/draft')).status).toBe(204);
    });
});

describe('registration', () => {
    it('a member registers themselves, twice is harmless', async () => {
        expect((await request(as(ada)).post('/p1/register').send({})).body.data.registered).toBe(1);
        const again = await request(as(ada)).post('/p1/register').send({});
        expect(again.body.data).toMatchObject({ registered: 0, alreadyRegistered: 1 });
        expect(db.tables.programme_registrations).toHaveLength(1);
    });
    it('a member cannot register someone else; a church admin only their own church', async () => {
        expect(
            (
                await request(as(ada))
                    .post('/p1/register')
                    .send({ userIds: ['u2'] })
            ).status,
        ).toBe(403);
        expect(
            (
                await request(as(admin1))
                    .post('/p1/register')
                    .send({ userIds: ['u1', 'u2'] })
            ).body.data.registered,
        ).toBe(2);
        expect(
            (
                await request(as(admin1))
                    .post('/p1/register')
                    .send({ userIds: ['u3'] })
            ).status,
        ).toBe(403);
        expect(
            (
                await request(as(officer))
                    .post('/p1/register')
                    .send({ userIds: ['u3'] })
            ).status,
        ).toBe(201);
    });
    it('rejects suspended members, drafts, full and past-deadline programmes', async () => {
        expect(
            (
                await request(as(admin1))
                    .post('/p1/register')
                    .send({ userIds: ['sus'] })
            ).status,
        ).toBe(400);
        expect((await request(as(ada)).post('/draft/register').send({})).status).toBe(404);
        db.tables.programmes[0].capacity = 1;
        await request(as(ada)).post('/p1/register').send({});
        expect(
            (
                await request(as(admin1))
                    .post('/p1/register')
                    .send({ userIds: ['u2'] })
            ).status,
        ).toBe(409);
        db.tables.programmes[0].capacity = null;
        db.tables.programmes[0].registrationDeadline = '2020-01-01T00:00:00Z';
        expect(
            (
                await request(as(admin1))
                    .post('/p1/register')
                    .send({ userIds: ['u2'] })
            ).status,
        ).toBe(400);
    });
    it('paid programmes start pending, free ones need no payment', async () => {
        await request(as(ada)).post('/p1/register').send({});
        expect(db.tables.programme_registrations[0].paymentStatus).toBe('NOT_REQUIRED');
        db.tables.programmes[0].fee = 2000;
        await request(as(admin1))
            .post('/p1/register')
            .send({ userIds: ['u2'] });
        expect(db.tables.programme_registrations[1].paymentStatus).toBe('PENDING');
    });
});

describe('payment, check-in, reports', () => {
    beforeEach(async () => {
        db.tables.programmes[0].fee = 2000;
        await request(as(admin1))
            .post('/p1/register')
            .send({ userIds: ['u1'] });
        await request(as(officer))
            .post('/p1/register')
            .send({ userIds: ['u3'] });
    });
    it('part payments accumulate until the fee is covered', async () => {
        await request(as(admin1)).patch('/p1/registrations/u1/payment').send({ amount: 500 });
        expect(db.tables.programme_registrations[0]).toMatchObject({ amountPaid: 500, paymentStatus: 'PENDING' });
        await request(as(admin1)).patch('/p1/registrations/u1/payment').send({ amount: 1500 });
        expect(db.tables.programme_registrations[0]).toMatchObject({ amountPaid: 2000, paymentStatus: 'PAID' });
    });
    it('a church admin cannot record payment for another church; paid registrations cannot be cancelled', async () => {
        expect((await request(as(admin1)).patch('/p1/registrations/u3/payment').send({ amount: 100 })).status).toBe(
            403,
        );
        await request(as(admin1)).patch('/p1/registrations/u1/payment').send({ amount: 100 });
        expect((await request(as(ada)).delete('/p1/registrations/u1')).status).toBe(409);
    });
    it('check-in is idempotent and flags unpaid fees', async () => {
        const first = await request(as(officer)).post('/p1/checkin').send({ raNumber: 'RA/u1' });
        expect(first.body.data).toMatchObject({ alreadyCheckedIn: false, paymentOutstanding: true });
        expect(
            (await request(as(officer)).post('/p1/checkin').send({ raNumber: 'RA/u1' })).body.data.alreadyCheckedIn,
        ).toBe(true);
        expect((await request(as(officer)).post('/p1/checkin').send({ raNumber: 'RA/u2' })).status).toBe(404); // not registered
        expect((await request(as(admin1)).post('/p1/checkin').send({ raNumber: 'RA/u3' })).status).toBe(403);
    });
    it('the register is scoped: church admin sees own church, officer sees all', async () => {
        expect((await request(as(admin1)).get('/p1/registrations')).body.results).toBe(1);
        expect((await request(as(officer)).get('/p1/registrations')).body.results).toBe(2);
        const rep = (await request(as(officer)).get('/p1/report')).body.data;
        expect(rep.totals).toMatchObject({ registered: 2, attended: 0, collected: 0 });
        expect(rep.byChurch.map((c: { churchName: string }) => c.churchName)).toEqual(['Alpha', 'Beta']);
    });
    it('guests only on joint programmes', async () => {
        expect(
            (
                await request(as(officer))
                    .post('/p1/guests')
                    .send({ names: ['Grace'] })
            ).status,
        ).toBe(400);
        db.tables.programmes[0].isJoint = true;
        expect(
            (
                await request(as(officer))
                    .post('/p1/guests')
                    .send({ names: ['Grace', 'Ruth'] })
            ).status,
        ).toBe(201);
        expect(db.tables.programme_guests).toHaveLength(2);
    });
});
