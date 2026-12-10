import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { saveProgress, submitAttempt } = await import('../src/controllers/attempt.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const minutesAgo = (m: number) => new Date(Date.now() - m * 60 * 1000).toISOString();

function appAs(userId: string) {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser({ id: userId, role: 'RA' });
        next();
    });
    app.patch('/save', saveProgress);
    app.post('/submit', submitAttempt);
    app.use(errorHandler);
    return app;
}

beforeEach(() => {
    db = createFakeSupabase({
        questions: [
            { id: 'q1', correctOption: 1, points: 1 },
            { id: 'q2', correctOption: 2, points: 1 },
        ],
        exam_attempts: [
            {
                id: 'att-1',
                userId: 'u1',
                status: 'STARTED',
                startedAt: minutesAgo(5),
                questions: ['q1', 'q2'],
                answers: { q1: 1 },
                exams: { status: 'PUBLISHED', passMark: 50, duration: 30 },
            },
            {
                id: 'att-late',
                userId: 'u1',
                status: 'STARTED',
                startedAt: minutesAgo(45),
                questions: ['q1', 'q2'],
                answers: { q1: 1 },
                exams: { status: 'PUBLISHED', passMark: 50, duration: 30 },
            },
        ],
        audit_logs: [],
    });
});

describe('saveProgress', () => {
    it('saves the owner’s answers', async () => {
        const res = await request(appAs('u1'))
            .patch('/save')
            .send({ attemptId: 'att-1', answers: { q1: 1, q2: 2 } });
        expect(res.status).toBe(200);
        expect(db.tables.exam_attempts[0].answers).toEqual({ q1: 1, q2: 2 });
    });
    it('refuses to touch someone else’s attempt (B2)', async () => {
        const res = await request(appAs('intruder'))
            .patch('/save')
            .send({ attemptId: 'att-1', answers: { q1: 0 } });
        expect(res.status).toBe(404);
        expect(db.tables.exam_attempts[0].answers).toEqual({ q1: 1 });
    });
    it('refuses saves after the deadline', async () => {
        const res = await request(appAs('u1'))
            .patch('/save')
            .send({ attemptId: 'att-late', answers: { q1: 1, q2: 2 } });
        expect(res.status).toBe(403);
    });
});

describe('submitAttempt', () => {
    it('grades the owner’s submission', async () => {
        const res = await request(appAs('u1'))
            .post('/submit')
            .send({ attemptId: 'att-1', answers: { q1: 1, q2: 2 } });
        expect(res.status).toBe(200);
        const row = db.tables.exam_attempts.find((r) => r.id === 'att-1')!;
        expect(row).toMatchObject({ status: 'SUBMITTED', examScore: 100, score: 80 });
    });
    it('refuses to submit someone else’s attempt (B2)', async () => {
        const res = await request(appAs('intruder'))
            .post('/submit')
            .send({ attemptId: 'att-1', answers: { q1: 1, q2: 2 } });
        expect(res.status).toBe(404);
        expect(db.tables.exam_attempts[0].status).toBe('STARTED');
    });
    it('a late submit only counts answers autosaved in time (B2)', async () => {
        const res = await request(appAs('u1'))
            .post('/submit')
            .send({ attemptId: 'att-late', answers: { q1: 1, q2: 2 } });
        expect(res.status).toBe(200);
        const row = db.tables.exam_attempts.find((r) => r.id === 'att-late')!;
        expect(row.examScore).toBe(50); // only q1 had been saved
    });
    it('cannot be submitted twice', async () => {
        await request(appAs('u1')).post('/submit').send({ attemptId: 'att-1', answers: {} });
        const again = await request(appAs('u1'))
            .post('/submit')
            .send({ attemptId: 'att-1', answers: { q1: 1, q2: 2 } });
        expect(again.status).toBe(400);
    });
});
