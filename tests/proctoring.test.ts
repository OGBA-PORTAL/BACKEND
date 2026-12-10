import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
const uploaded: string[] = [];
vi.mock('../src/config/supabase.js', () => ({
    supabase: {
        from: (t: string) => db.from(t),
        storage: {
            createBucket: async () => ({}),
            from: () => ({
                upload: async (path: string) => {
                    uploaded.push(path);
                    return { error: null };
                },
                createSignedUrls: async (paths: string[]) => ({
                    data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}` })),
                }),
            }),
        },
    },
}));

const ctrl = await import('../src/controllers/proctor.controller.js');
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
    app.post(
        '/attempts/:attemptId/proctor',
        validate({ params: v.attemptIdParams, body: v.proctorEventBody }),
        ctrl.recordEvent,
    );
    app.get('/attempts/:attemptId/proctor', ctrl.reviewAttempt);
    app.use(errorHandler);
    return app;
};
const ada = { id: 'u1', role: 'RA', churchId: 'c1' };
const send = (type: string, extra: Record<string, unknown> = {}, user: Record<string, unknown> = ada) =>
    request(as(user))
        .post('/attempts/a1/proctor')
        .send({ type, ...extra });

/** Each violation needs to be outside the 3s "same incident" window. */
const ageLastEvent = () => {
    for (const e of db.tables.proctor_events) e.createdAt = new Date(Date.now() - 60_000).toISOString();
};

beforeEach(() => {
    uploaded.length = 0;
    db = createFakeSupabase({
        users: [{ id: 'u1', firstName: 'Ada', lastName: 'Obi', raNumber: 'RA/1', churchId: 'c1' }],
        exam_attempts: [
            {
                id: 'a1',
                userId: 'u1',
                status: 'STARTED',
                startedAt: new Date().toISOString(),
                questions: ['q1', 'q2'],
                answers: { q1: 0 },
                violationCount: 0,
                cameraStatus: 'UNKNOWN',
                autoSubmitted: false,
                exams: { duration: 30 },
            },
        ],
        questions: [
            { id: 'q1', correctOption: 0, points: 1 },
            { id: 'q2', correctOption: 1, points: 1 },
        ],
        proctor_events: [],
        audit_logs: [],
    });
});

describe('POST /attempts/:id/proctor', () => {
    it('records camera status without counting a warning', async () => {
        const res = await send('CAMERA_DENIED');
        expect(res.body.data).toMatchObject({ counted: false, violationCount: 0, autoSubmitted: false });
        expect(db.tables.exam_attempts[0].cameraStatus).toBe('DENIED');
    });
    it('counts warnings, stores the snapshot, and reports what is left', async () => {
        const res = await send('FACE_MISSING', { snapshot: 'AAAA' });
        expect(res.body.data).toMatchObject({ counted: true, violationCount: 1, remaining: 2, max: 3 });
        expect(uploaded).toHaveLength(1);
        expect(db.tables.proctor_events[0].snapshotPath).toBe(uploaded[0]);
    });
    it('does not double count signals from the same incident', async () => {
        await send('TAB_SWITCH');
        const res = await send('FULLSCREEN_EXIT');
        expect(res.body.data).toMatchObject({ counted: false, violationCount: 1 });
        expect(db.tables.proctor_events).toHaveLength(2);
    });
    it('auto-submits on the 3rd warning, grading the answers sent with it', async () => {
        await send('TAB_SWITCH');
        ageLastEvent();
        await send('LOOKING_AWAY');
        ageLastEvent();
        const res = await send('MULTIPLE_FACES', { answers: { q1: 0, q2: 1 } });
        expect(res.body.data).toMatchObject({ violationCount: 3, autoSubmitted: true });
        expect(db.tables.exam_attempts[0]).toMatchObject({ status: 'SUBMITTED', autoSubmitted: true, examScore: 100 });
    });
    it("refuses events for someone else's or an already submitted attempt", async () => {
        expect((await send('TAB_SWITCH', {}, { id: 'intruder', role: 'RA' })).status).toBe(404);
        db.tables.exam_attempts[0].status = 'SUBMITTED';
        expect((await send('TAB_SWITCH')).status).toBe(409);
    });
    it('rejects unknown event types and oversized snapshots', async () => {
        expect((await send('SOMETHING_ELSE')).status).toBe(400);
        expect((await send('FACE_MISSING', { snapshot: 'A'.repeat(100_000) })).status).toBe(400);
    });
});

describe('GET /attempts/:id/proctor (review)', () => {
    beforeEach(async () => {
        await send('FACE_MISSING', { snapshot: 'AAAA' });
    });
    it('gives reviewers the timeline with short-lived snapshot links', async () => {
        const res = await request(as({ id: 'o1', role: 'ASSOCIATION_OFFICER' })).get('/attempts/a1/proctor');
        expect(res.status).toBe(200);
        expect(res.body.data.events[0].snapshotUrl).toMatch(/^https:\/\/signed\//);
        expect(res.body.data.attempt.member.raNumber).toBe('RA/1');
    });
    it('church admins only see their own church', async () => {
        expect(
            (await request(as({ id: 'ca', role: 'CHURCH_ADMIN', churchId: 'c1' })).get('/attempts/a1/proctor')).status,
        ).toBe(200);
        expect(
            (await request(as({ id: 'cb', role: 'CHURCH_ADMIN', churchId: 'c2' })).get('/attempts/a1/proctor')).status,
        ).toBe(404);
    });
});
