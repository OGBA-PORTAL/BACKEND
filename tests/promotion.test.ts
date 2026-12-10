import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const ctrl = await import('../src/controllers/promotion.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.get('/:id/promotions/preview', ctrl.previewPromotions);
    app.post('/:id/promotions', ctrl.runPromotions);
    app.get('/:id/promotions', ctrl.listPromotions);
    app.use(errorHandler);
    return app;
};
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };

const attempt = (id: string, userId: string, examId: string, extra = {}) => ({
    id,
    userId,
    examId,
    status: 'SUBMITTED',
    passed: true,
    assessedAt: '2027-01-01',
    isWithheld: false,
    ...extra,
});
const user = (id: string, rankId: string | null) => ({
    id,
    firstName: id,
    lastName: 'X',
    raNumber: `RA/${id}`,
    rankId,
    churchId: 'c1',
});

beforeEach(() => {
    db = createFakeSupabase({
        ranks: [
            { id: 'r1', name: 'Page', level: 1 },
            { id: 'r2', name: 'Squire', level: 2 },
            { id: 'r3', name: 'Knight', level: 3 },
        ],
        exams: [
            { id: 'e1', rankId: 'r1', resultsReleased: true },
            { id: 'e2', rankId: 'r2', resultsReleased: true },
            { id: 'e3', rankId: 'r3', resultsReleased: false },
        ],
        users: [
            user('new', null),
            user('page', 'r1'),
            user('failed', 'r1'),
            user('unreleased', 'r2'),
            user('done', 'r2'),
            user('held', 'r1'),
        ],
        exam_attempts: [
            attempt('a1', 'new', 'e1'), // no rank → Page
            attempt('a2', 'page', 'e2'), // Page → Squire
            attempt('a3', 'failed', 'e2', { passed: false }),
            attempt('a4', 'unreleased', 'e3'), // results not released
            attempt('a5', 'done', 'e2'), // already Squire: old pass
            attempt('a6', 'held', 'e2', { isWithheld: true }),
        ],
        programmes: [
            { id: 'rw', title: 'RA Week 2027', type: 'RA_WEEK', status: 'PUBLISHED' },
            { id: 'camp', title: 'Camp', type: 'CONFERENCE_CAMP', status: 'PUBLISHED' },
            { id: 'rwd', title: 'RA Week draft', type: 'RA_WEEK', status: 'DRAFT' },
        ],
        rank_promotions: [],
        notifications: [],
    });
});

describe('RA Week promotions', () => {
    it('previews exactly who qualifies and changes nothing', async () => {
        const res = await request(as(officer)).get('/rw/promotions/preview');
        const names = res.body.data.promotions
            .map((p: { userId: string; toRank: string }) => `${p.userId}→${p.toRank}`)
            .sort();
        expect(names).toEqual(['new→Page', 'page→Squire']);
        expect(res.body.data.skipped.alreadyPromoted).toBe(1);
        expect(db.tables.users.find((u) => u.id === 'page')!.rankId).toBe('r1');
        expect(db.tables.rank_promotions).toHaveLength(0);
    });
    it('promotes the qualified by one rank, records it, and notifies them', async () => {
        const res = await request(as(officer)).post('/rw/promotions');
        expect(res.body.data.promoted).toBe(2);
        expect(db.tables.users.find((u) => u.id === 'new')!.rankId).toBe('r1');
        expect(db.tables.users.find((u) => u.id === 'page')!.rankId).toBe('r2');
        expect(db.tables.users.find((u) => u.id === 'failed')!.rankId).toBe('r1');
        expect(db.tables.users.find((u) => u.id === 'held')!.rankId).toBe('r1');
        expect(db.tables.rank_promotions).toHaveLength(2);
        expect(db.tables.notifications.map((n) => n.userId).sort()).toEqual(['new', 'page']);
        const history = await request(as(officer)).get('/rw/promotions');
        expect(history.body.data.promotions.map((p: { toRank: string }) => p.toRank).sort()).toEqual([
            'Page',
            'Squire',
        ]);
    });
    it('running it again promotes nobody twice', async () => {
        await request(as(officer)).post('/rw/promotions');
        const again = await request(as(officer)).post('/rw/promotions');
        expect(again.body.data.promoted).toBe(0);
        expect(db.tables.users.find((u) => u.id === 'page')!.rankId).toBe('r2');
        expect(db.tables.rank_promotions).toHaveLength(2);
    });
    it('only works on an open RA Week', async () => {
        expect((await request(as(officer)).post('/camp/promotions')).status).toBe(400);
        expect((await request(as(officer)).post('/rwd/promotions')).status).toBe(400);
    });
});
