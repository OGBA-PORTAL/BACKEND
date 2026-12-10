import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));

const ctrl = await import('../src/controllers/payment.controller.js');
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
    app.get('/review', ctrl.listForReview);
    app.post('/:id/resolve', validate({ body: v.resolveReviewBody }), ctrl.resolveReview);
    app.use(errorHandler);
    return app;
};
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };

beforeEach(() => {
    db = createFakeSupabase({
        users: [{ id: 'u1', firstName: 'Ada', lastName: 'Obi', raNumber: 'RA/1' }],
        churches: [{ id: 'c1', name: 'Alpha' }],
        audit_logs: [],
        online_payments: [
            {
                id: 'p1',
                status: 'REVIEW',
                purpose: 'EXAM_FEES',
                amount: 5000,
                payerId: 'u1',
                churchId: 'c1',
                reviewReason: 'Some already paid',
                resolvedAt: null,
            },
            {
                id: 'p2',
                status: 'REVIEW',
                purpose: 'DUES',
                amount: 100,
                payerId: 'u1',
                churchId: 'c1',
                reviewReason: 'x',
                resolvedAt: '2026-01-01T00:00:00Z',
                resolution: 'Refunded',
            },
            { id: 'p3', status: 'PAID', purpose: 'DUES', amount: 100, payerId: 'u1', churchId: 'c1', resolvedAt: null },
        ],
    });
});

describe('payments held for review', () => {
    it('lists open ones with who and which church, and the resolved ones on request', async () => {
        const open = await request(as(officer)).get('/review');
        expect(open.body.data.payments).toHaveLength(1);
        expect(open.body.data.payments[0]).toMatchObject({
            id: 'p1',
            churchName: 'Alpha',
            payerName: 'Ada Obi (RA/1)',
            amount: 5000,
        });
        const done = await request(as(officer)).get('/review').query({ resolved: '1' });
        expect(done.body.data.payments.map((p: { id: string }) => p.id)).toEqual(['p2']);
    });
    it('resolving needs a note, closes it out once, and is recorded', async () => {
        expect((await request(as(officer)).post('/p1/resolve').send({ note: '' })).status).toBe(400);
        expect((await request(as(officer)).post('/p1/resolve').send({ note: 'Refunded ₦2,000 in Bachs' })).status).toBe(
            200,
        );
        expect(db.tables.online_payments[0]).toMatchObject({
            resolution: 'Refunded ₦2,000 in Bachs',
            resolvedBy: 'o1',
        });
        expect((await request(as(officer)).post('/p1/resolve').send({ note: 'again' })).status).toBe(404);
        expect((await request(as(officer)).get('/review')).body.data.payments).toHaveLength(0);
        expect(db.tables.audit_logs).toHaveLength(1);
    });
    it('a normal paid payment cannot be "resolved"', async () => {
        expect((await request(as(officer)).post('/p3/resolve').send({ note: 'nothing' })).status).toBe(404);
    });
});
