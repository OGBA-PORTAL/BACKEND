import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const { getPublishedExams } = await import('../src/controllers/exam.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

beforeEach(() => {
    db = createFakeSupabase({
        exams: [
            {
                id: 'e1',
                status: 'PUBLISHED',
                ranks: { level: 1 },
                exam_attempts: [{ count: 0 }],
                createdAt: '2026-01-01',
            },
            {
                id: 'e2',
                status: 'PUBLISHED',
                ranks: { level: 2 },
                exam_attempts: [{ count: 0 }],
                createdAt: '2026-01-02',
            },
            {
                id: 'e3',
                status: 'PUBLISHED',
                ranks: { level: 3 },
                exam_attempts: [{ count: 0 }],
                createdAt: '2026-01-03',
            },
        ],
    });
});

const asMember = (rankLevel: number | undefined) => {
    const app = express();
    app.use((req, _res, next) => {
        req.user = testUser({
            id: 'u',
            role: 'RA',
            ranks: rankLevel === undefined ? null : { name: 'Rank', level: rankLevel },
        });
        next();
    });
    app.get('/published', getPublishedExams);
    app.use(errorHandler);
    return app;
};

describe('A4: eligibility is decided by the server', () => {
    it('marks only the exact next rank as eligible', async () => {
        const res = await request(asMember(1)).get('/published');
        const eligible = Object.fromEntries(
            res.body.data.exams.map((e: { id: string; eligibility: { eligible: boolean } }) => [
                e.id,
                e.eligibility.eligible,
            ]),
        );
        expect(eligible).toEqual({ e3: false, e2: true, e1: false });
    });
    it('treats a member with no rank as level 0', async () => {
        const res = await request(asMember(undefined)).get('/published');
        expect(res.body.data.exams.find((e: { id: string }) => e.id === 'e1').eligibility.eligible).toBe(true);
    });
});
