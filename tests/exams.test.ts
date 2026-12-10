import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { createExam, deleteExam, releaseExamResults, retractExamResults } =
    await import('../src/controllers/exam.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
    req.user = testUser({ id: 'admin', role: 'SYSTEM_ADMIN' });
    next();
});
app.post('/exams', createExam);
app.delete('/exams/:id', deleteExam);
app.patch('/exams/:id/release', releaseExamResults);
app.patch('/exams/:id/retract', retractExamResults);
app.use(errorHandler);

const body = { title: 'New cycle', rankId: 'r1', duration: 30, passMark: 50 };

beforeEach(() => {
    db = createFakeSupabase({
        exams: [
            { id: 'live', title: 'Live', rankId: 'r1', status: 'PUBLISHED', resultsReleased: false },
            { id: 'old', title: 'Old', rankId: 'r2', status: 'COMPLETED', resultsReleased: true },
            { id: 'empty', title: 'Empty', rankId: 'r3', status: 'DRAFT' },
        ],
        exam_attempts: [
            { id: 'a1', examId: 'live', userId: 'u1' },
            { id: 'a2', examId: 'old', userId: 'u1' },
        ],
        questions: [{ id: 'q1', examId: 'empty' }],
        audit_logs: [],
    });
});

describe('B6: archive instead of delete', () => {
    it('blocks a second live exam for the same rank', async () => {
        expect((await request(app).post('/exams').send(body)).status).toBe(400);
    });
    it('allows a new exam once the previous one for that rank is COMPLETED', async () => {
        const res = await request(app)
            .post('/exams')
            .send({ ...body, rankId: 'r2' });
        expect(res.status).toBe(201);
        expect(db.tables.exams.some((e) => e.id === 'old' && e.status === 'COMPLETED')).toBe(true);
    });
    it('refuses to delete an exam that has attempts, keeping its results', async () => {
        const res = await request(app).delete('/exams/live');
        expect(res.status).toBe(409);
        expect(db.tables.exams.some((e) => e.id === 'live')).toBe(true);
        expect(db.tables.exam_attempts).toHaveLength(2);
    });
    it('deletes an exam with no attempts, and audits it', async () => {
        const res = await request(app).delete('/exams/empty');
        expect(res.status).toBe(200);
        expect(db.tables.exams.some((e) => e.id === 'empty')).toBe(false);
        expect(db.tables.audit_logs.map((l) => l.action)).toContain('DELETE_EXAM');
    });
});

describe('D6: releasing and retracting results is audited', () => {
    it('writes audit entries', async () => {
        await request(app).patch('/exams/live/release');
        await request(app).patch('/exams/live/retract');
        expect(db.tables.audit_logs.map((l) => l.action)).toEqual(['RELEASE_RESULTS', 'RETRACT_RESULTS']);
    });
});
