import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const ctrl = await import('../src/controllers/programme.controller.js');
const teams = await import('../src/controllers/team.controller.js');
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
    app.post('/:id/register', validate({ body: v.registerProgrammeBody }), ctrl.registerForProgramme);
    app.post('/:id/teams', validate({ body: v.createTeamBody }), teams.createTeam);
    app.get('/:id/teams', teams.listTeams);
    app.patch('/:id/teams/:teamId', validate({ body: v.updateTeamBody }), teams.updateTeam);
    app.delete('/:id/teams/:teamId', teams.deleteTeam);
    app.patch('/:id/teams/:teamId/payment', validate({ body: v.recordPaymentBody }), teams.recordTeamPayment);
    app.use(errorHandler);
    return app;
};
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const admin1 = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };
const admin2 = { id: 'ca2', role: 'CHURCH_ADMIN', churchId: 'c2' };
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
    title: 'Parade',
    type: 'PARADE_COMPETITION',
    status: 'PUBLISHED',
    capacity: null,
    fee: null,
    registrationDeadline: null,
    isJoint: false,
    entryMode: 'TEAM',
    teamMin: 2,
    teamMax: 4,
    formFields: [{ id: 'uniform', label: 'Uniform ready', type: 'YES_NO', required: true }],
    startsAt: '2027-01-01T00:00:00Z',
    ...extra,
});
const body = (extra = {}) => ({
    name: 'Lions',
    memberIds: ['u1', 'u2'],
    captainId: 'u1',
    responses: { uniform: true },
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
            member('u4', 'c1'),
            member('u3', 'c2'),
            member('u5', 'c2'),
            member('sus', 'c1', { status: 'SUSPENDED' }),
        ],
        programmes: [programme()],
        programme_registrations: [],
        programme_teams: [],
    });
});

describe('team entries', () => {
    it('a church admin enters a team; every member gets their own registration', async () => {
        const res = await request(as(admin1)).post('/p1/teams').send(body());
        expect(res.status).toBe(201);
        expect(db.tables.programme_teams).toHaveLength(1);
        expect(db.tables.programme_teams[0].responses).toEqual({ uniform: true });
        expect(db.tables.programme_registrations.map((r) => r.userId).sort()).toEqual(['u1', 'u2']);
        expect(db.tables.programme_registrations.every((r) => r.teamId === db.tables.programme_teams[0].id)).toBe(true);
    });
    it('members cannot enter teams or register alone for a team event', async () => {
        expect((await request(as(ada)).post('/p1/teams').send(body())).status).toBe(403);
        const alone = await request(as(ada)).post('/p1/register').send({});
        expect(alone.status).toBe(400);
        expect(alone.body.message).toContain('team');
    });
    it('enforces size, captain, required answers and the church boundary', async () => {
        const a = as(admin1);
        expect(
            (
                await request(a)
                    .post('/p1/teams')
                    .send(body({ memberIds: ['u1'], captainId: 'u1' }))
            ).status,
        ).toBe(400);
        expect(
            (
                await request(a)
                    .post('/p1/teams')
                    .send(body({ captainId: 'u4' }))
            ).status,
        ).toBe(400);
        expect(
            (
                await request(a)
                    .post('/p1/teams')
                    .send(body({ responses: {} }))
            ).status,
        ).toBe(400);
        expect(
            (
                await request(a)
                    .post('/p1/teams')
                    .send(body({ memberIds: ['u1', 'u3'] }))
            ).status,
        ).toBe(403);
        expect(
            (
                await request(a)
                    .post('/p1/teams')
                    .send(body({ memberIds: ['u1', 'sus'] }))
            ).status,
        ).toBe(400);
        expect(db.tables.programme_teams).toHaveLength(0);
    });
    it('an officer can enter a team but it must still be from one church', async () => {
        const o = as(officer);
        expect(
            (
                await request(o)
                    .post('/p1/teams')
                    .send(body({ memberIds: ['u1', 'u3'] }))
            ).status,
        ).toBe(400);
        expect((await request(o).post('/p1/teams').send(body())).status).toBe(201);
    });
    it('one team per church, named after the church', async () => {
        const a = as(admin1);
        await request(a).post('/p1/teams').send(body());
        expect(db.tables.programme_teams[0].name).toBe('Alpha');
        const again = await request(a)
            .post('/p1/teams')
            .send(body({ memberIds: ['u4', 'u1'], captainId: 'u4' }));
        expect(again.status).toBe(409);
        expect(db.tables.programme_teams).toHaveLength(1);
    });
    it('capacity counts teams', async () => {
        db.tables.programmes[0].capacity = 1;
        await request(as(admin1)).post('/p1/teams').send(body());
        const res = await request(as(admin2))
            .post('/p1/teams')
            .send(body({ memberIds: ['u3', 'u5'], captainId: 'u3' }));
        expect(res.status).toBe(409);
    });
    it("church admins only see and change their own church's teams", async () => {
        await request(as(admin1)).post('/p1/teams').send(body());
        const id = db.tables.programme_teams[0].id;
        const mine = await request(as(admin1)).get('/p1/teams');
        expect(mine.body.data.teams).toHaveLength(1);
        expect(mine.body.data.teams[0].members).toHaveLength(2);
        expect((await request(as(admin2)).get('/p1/teams')).body.data.teams).toHaveLength(0);
        expect((await request(as(admin2)).delete(`/p1/teams/${id}`)).status).toBe(403);
    });
    it('the programme list counts places in teams, not members', async () => {
        await request(as(admin1)).post('/p1/teams').send(body());
        const res = await request(as(ada)).get('/');
        expect(res.body.data.programmes[0].registeredCount).toBe(1);
        expect(res.body.data.programmes[0].myRegistration).not.toBeNull();
    });
    it('a team can be edited, swapping members', async () => {
        const a = as(admin1);
        await request(a).post('/p1/teams').send(body());
        const id = db.tables.programme_teams[0].id;
        const res = await request(a)
            .patch(`/p1/teams/${id}`)
            .send({ memberIds: ['u1', 'u4'] });
        expect(res.status).toBe(200);
        expect(db.tables.programme_registrations.map((r) => r.userId).sort()).toEqual(['u1', 'u4']);
        const badCaptain = await request(a)
            .patch(`/p1/teams/${id}`)
            .send({ memberIds: ['u1', 'u2'], captainId: 'u4' });
        expect(badCaptain.status).toBe(400);
    });
    it('fee is per team: payment settles the team and all its members', async () => {
        db.tables.programmes[0].fee = 10000;
        await request(as(admin1)).post('/p1/teams').send(body());
        const a = as(officer);
        const id = db.tables.programme_teams[0].id;
        expect(db.tables.programme_registrations[0].paymentStatus).toBe('PENDING');
        await request(a).patch(`/p1/teams/${id}/payment`).send({ amount: 4000 });
        expect(db.tables.programme_teams[0].paymentStatus).toBe('PENDING');
        await request(a).patch(`/p1/teams/${id}/payment`).send({ amount: 6000 });
        expect(db.tables.programme_teams[0].paymentStatus).toBe('PAID');
        expect(db.tables.programme_registrations.every((r) => r.paymentStatus === 'PAID')).toBe(true);
        expect((await request(a).delete(`/p1/teams/${id}`)).status).toBe(409); // paid: cannot withdraw
    });
    it('a church admin cannot mark their team paid by hand', async () => {
        db.tables.programmes[0].fee = 10000;
        await request(as(admin1)).post('/p1/teams').send(body());
        const id = db.tables.programme_teams[0].id;
        const res = await request(as(admin1)).patch(`/p1/teams/${id}/payment`).send({ amount: 10000 });
        expect(res.status).toBe(403);
        expect(db.tables.programme_teams[0].paymentStatus).toBe('PENDING');
    });
    it('an unpaid team can be withdrawn, freeing its members', async () => {
        const a = as(admin1);
        await request(a).post('/p1/teams').send(body());
        const id = db.tables.programme_teams[0].id;
        expect((await request(a).delete(`/p1/teams/${id}`)).status).toBe(200);
        expect(db.tables.programme_registrations).toHaveLength(0);
    });
    it('team events must be created with valid size limits', async () => {
        const bad = await request(as(officer))
            .post('/')
            .send({ title: 'Parade', entryMode: 'TEAM', teamMin: 5, teamMax: 3 });
        expect(bad.status).toBe(400);
        expect(
            (await request(as(officer)).post('/').send({ title: 'Parade', entryMode: 'TEAM', teamMin: 3, teamMax: 6 }))
                .status,
        ).toBe(201);
    });
});
