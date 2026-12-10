import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const results = await import('../src/controllers/result.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.get('/my', results.getMyResults);
    app.get('/all', results.getAllResults);
    app.get('/church', results.getChurchResults);
    app.get('/:id', results.getDetailedResult);
    app.use(errorHandler);
    return app;
};

const attempt = (over: Record<string, unknown>) => ({
    status: 'SUBMITTED',
    isWithheld: false,
    score: 72,
    examScore: 80,
    ltcScore: 5,
    hikingScore: 3,
    totalPoints: 10,
    answers: { q1: 1 },
    questions: ['q1'],
    submittedAt: '2026-12-01T10:00:00Z',
    ...over,
});
const released = { title: 'Exam A', passMark: 50, resultsReleased: true };
const unreleased = { title: 'Exam B', passMark: 50, resultsReleased: false };

beforeEach(() => {
    db = createFakeSupabase({
        questions: [{ id: 'q1', text: 'Q', options: ['a', 'b'], correctOption: 1, points: 1 }],
        exam_attempts: [
            attempt({
                id: 'pass',
                userId: 'u1',
                examId: 'e1',
                passed: true,
                assessedAt: '2026-12-02T09:00:00Z',
                exams: released,
                users: { firstName: 'A', lastName: 'B', raNumber: 'R1', churchId: 'c1' },
            }),
            attempt({
                id: 'pending',
                userId: 'u1',
                examId: 'e1',
                passed: false,
                assessedAt: null,
                exams: released,
                users: { firstName: 'C', lastName: 'D', raNumber: 'R2', churchId: 'c1' },
            }),
            attempt({
                id: 'hidden',
                userId: 'u1',
                examId: 'e2',
                passed: true,
                assessedAt: '2026-12-02T09:00:00Z',
                exams: unreleased,
                users: { firstName: 'E', lastName: 'F', raNumber: 'R3', churchId: 'c1' },
            }),
            attempt({
                id: 'other-church',
                userId: 'u9',
                examId: 'e1',
                passed: true,
                assessedAt: '2026-12-02T09:00:00Z',
                exams: released,
                users: { firstName: 'G', lastName: 'H', raNumber: 'R4', churchId: 'c2' },
            }),
        ],
        audit_logs: [],
    });
});

describe('getMyResults (A3, B1)', () => {
    it('shows scores only for released + assessed results', async () => {
        const res = await request(as({ id: 'u1', role: 'RA' })).get('/my');
        const byId = Object.fromEntries(res.body.data.results.map((r: { id: string }) => [r.id, r]));
        expect(byId.pass).toMatchObject({ score: 72, outcome: 'PASSED', statusDisplay: 'Passed' });
        expect(byId.pending).toMatchObject({ score: null, passed: null, outcome: 'PENDING_ASSESSMENT' });
        expect(byId.hidden).toMatchObject({ score: null, examScore: null, ltcScore: null, outcome: 'SUBMITTED' });
        expect(byId.pass.answers).toBeUndefined();
    });
});

describe('getAllResults (D3)', () => {
    it('applies the church filter without dropping other results or the ordering', async () => {
        const res = await request(as({ id: 'a', role: 'SYSTEM_ADMIN' })).get('/all?churchId=c2');
        expect(res.body.data.results.map((r: { id: string }) => r.id)).toEqual(['other-church']);
        const all = await request(as({ id: 'a', role: 'SYSTEM_ADMIN' })).get('/all?examId=e1');
        expect(all.body.data.results.map((r: { id: string }) => r.id).sort()).toEqual([
            'other-church',
            'pass',
            'pending',
        ]);
    });
    it('gives admins full data plus the outcome', async () => {
        const res = await request(as({ id: 'a', role: 'SYSTEM_ADMIN' })).get('/all?examId=e1');
        const pending = res.body.data.results.find((r: { id: string }) => r.id === 'pending');
        expect(pending).toMatchObject({ score: 72, outcome: 'PENDING_ASSESSMENT' });
    });
});

describe('getDetailedResult', () => {
    it('blocks a member from another member’s result', async () => {
        const res = await request(as({ id: 'u2', role: 'RA' })).get('/pass');
        expect(res.status).toBe(403);
    });
    it('blocks pending-assessment results for the member and church admin', async () => {
        expect((await request(as({ id: 'u1', role: 'RA' })).get('/pending')).status).toBe(403);
        expect((await request(as({ id: 'ca', role: 'CHURCH_ADMIN', churchId: 'c1' })).get('/pending')).status).toBe(
            403,
        );
    });
    it('blocks church admins from other churches', async () => {
        expect(
            (await request(as({ id: 'ca', role: 'CHURCH_ADMIN', churchId: 'c1' })).get('/other-church')).status,
        ).toBe(403);
    });
    it('lets the owner see a final released result', async () => {
        const res = await request(as({ id: 'u1', role: 'RA' })).get('/pass');
        expect(res.status).toBe(200);
        expect(res.body.data.attempt.outcome).toBe('PASSED');
    });
});
