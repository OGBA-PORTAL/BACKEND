import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));
vi.mock('../src/middleware/authMiddleware.js', async (orig) => {
    const m = await orig<typeof import('../src/middleware/authMiddleware.js')>();
    return {
        ...m,
        protect: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
            req.user = testUser(JSON.parse(String(req.headers['x-user'])));
            next();
        },
    };
});

const reportRoutes = (await import('../src/routes/report.routes.js')).default;
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { estimateGatewayFee, resolveGatewayFee, lagosDay } = await import('../src/domain/paymentReport.js');

const app = express();
app.use(express.json());
app.use('/reports', reportRoutes);
app.use(errorHandler);
const as = (user: Record<string, unknown>) => {
    const h = { 'x-user': JSON.stringify(user) };
    return {
        get: (u: string) => request(app).get(u).set(h),
        put: (u: string, b: object) => request(app).put(u).set(h).send(b),
        patch: (u: string, b: object) => request(app).patch(u).set(h).send(b),
        post: (u: string, b: object) => request(app).post(u).set(h).send(b),
        del: (u: string) => request(app).delete(u).set(h),
    };
};
const sysadmin = { id: 's1', role: 'SYSTEM_ADMIN' };
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };

beforeEach(() => {
    db = createFakeSupabase({
        churches: [{ id: 'c1', name: 'Calvary B.C' }],
        users: [
            { id: 'u1', firstName: 'Tola', lastName: 'Ade', raNumber: 'RA/1', churchId: 'c1' },
            { id: 'x1', firstName: 'Lagbaja', lastName: 'Lasun', raNumber: 'EXT/CONF/1', churchId: null },
            { id: 's1', firstName: 'System', lastName: 'Admin', raNumber: 'RA/HQ', churchId: null },
        ],
        organisations: [{ id: 'A', name: 'Conference', code: 'CONF' }],
        programmes: [{ id: 'g1', title: 'RA Week 2026', fee: 3000 }],
        dues_years: [{ id: 'y1', year: 2026 }],
        church_dues: [{ id: 'd1', duesYearId: 'y1', churchId: 'c1', amountDue: 20000, amountPaid: 15000 }],
        dues_payments: [
            {
                id: 'dp1',
                churchDuesId: 'd1',
                amount: 5000,
                note: 'Online payment p1',
                recordedBy: 'u1',
                createdAt: '2026-12-11T14:42:00Z',
            },
            {
                id: 'dp2',
                churchDuesId: 'd1',
                amount: 10000,
                note: 'Cash at HQ',
                recordedBy: 's1',
                createdAt: '2026-11-20T09:00:00Z',
            },
        ],
        exam_fees: [
            {
                id: 'f1',
                userId: 'u1',
                churchId: 'c1',
                rankLevel: 2,
                amount: 2000,
                amountPaid: 2000,
                status: 'PAID',
                paidMethod: 'MANUAL',
                paidAt: '2026-12-01T10:00:00Z',
                recordedBy: 's1',
                paymentId: null,
            },
            {
                id: 'f2',
                userId: 'u1',
                churchId: 'c1',
                rankLevel: 3,
                amount: 2000,
                amountPaid: 500,
                status: 'PENDING',
                paidMethod: null,
                paidAt: null,
                paymentId: null,
            },
        ],
        programme_registrations: [],
        programme_teams: [],
        online_payments: [
            {
                id: 'p1',
                purpose: 'DUES',
                status: 'PAID',
                amount: 5000,
                payerId: 'u1',
                churchId: 'c1',
                paidAt: '2026-12-11T14:42:00Z',
                createdAt: '2026-12-11T14:40:00Z',
                chargeId: 'ch_1',
            },
            {
                id: 'pOrg',
                purpose: 'ORG_EXAM',
                status: 'PAID',
                amount: 6000,
                platformFee: 500,
                orgAmount: 5500,
                organisationId: 'A',
                payerId: 'x1',
                paidAt: '2026-12-11T15:00:00Z',
                createdAt: '2026-12-11T14:58:00Z',
                chargeId: 'ch_2',
            },
            {
                id: 'pHeld',
                purpose: 'DUES',
                status: 'REVIEW',
                amount: 1000,
                payerId: 'u1',
                createdAt: '2026-12-05T10:00:00Z',
                reviewReason: 'Amount mismatch',
            },
            {
                id: 'pLost',
                purpose: 'DUES',
                status: 'PAID',
                amount: 700,
                payerId: 'u1',
                churchId: 'c1',
                paidAt: '2026-12-06T10:00:00Z',
                createdAt: '2026-12-06T09:59:00Z',
            },
        ],
        org_ledger: [{ id: 'l1', organisationId: 'A', kind: 'CHARGE', amount: 5500, paymentId: 'pOrg' }],
        payment_settings: [{ id: 1, gatewayPercent: 1.5, gatewayFlat: 100, gatewayCap: 2000 }],
        audit_logs: [],
    });
});

describe('gateway fee maths', () => {
    it('estimates percent + flat, capped, and says nothing when no rule is set', () => {
        expect(estimateGatewayFee(5000, { percent: 1.5, flat: 100, cap: 2000 })).toBe(175);
        expect(estimateGatewayFee(500000, { percent: 1.5, flat: 100, cap: 2000 })).toBe(2000);
        expect(estimateGatewayFee(5000, { percent: null, flat: null, cap: null })).toBeNull();
    });
    it('a stored figure beats the estimate', () => {
        const rule = { percent: 1.5, flat: 100, cap: null };
        expect(resolveGatewayFee(5000, { fee: 90, source: 'MANUAL' }, rule)).toEqual({ fee: 90, source: 'MANUAL' });
        expect(resolveGatewayFee(5000, { fee: null, source: null }, rule)).toEqual({ fee: 175, source: 'ESTIMATE' });
    });
    it('puts a payment on its Nigerian calendar day', () => {
        expect(lagosDay('2026-12-31T23:30:00Z')).toBe('2027-01-01');
    });
});

describe('the payments report', () => {
    it('counts each payment once, online or by hand, with date, fees and the organisation split', async () => {
        const res = await as(officer).get('/reports/payments');
        expect(res.status).toBe(200);
        const { lines, summary } = res.body.data;
        // dues: one online (not also counted from its ledger row) + one cash; exam fee by hand; organisation payment; lost-ledger payment
        expect(lines.filter((l: { stream: string }) => l.stream === 'DUES')).toHaveLength(3);
        expect(lines.map((l: { id: string }) => l.id)).not.toContain('dp1');
        expect(summary.totals.gross).toBe(5000 + 6000 + 700 + 10000 + 2000);
        expect(summary.byMethod.MANUAL.gross).toBe(12000);
        const org = lines.find((l: { id: string }) => l.id === 'pOrg');
        expect(org).toMatchObject({
            portalFee: 500,
            owedToOrganisation: 5500,
            gatewayFee: 190,
            gatewayFeeSource: 'ESTIMATE',
        });
        expect(summary.totals.portalFee).toBe(500);
        expect(summary.totals.owedToOrganisations).toBe(5500);
    });
    it('labels estimated and unset gateway figures instead of passing them off as exact', async () => {
        const est = (await as(officer).get('/reports/payments')).body.data.summary.gatewayFee;
        expect(est.estimated).toBeGreaterThan(0);
        expect(est.actual).toBe(0);
        db.tables.payment_settings = [{ id: 1, gatewayPercent: null, gatewayFlat: null, gatewayCap: null }];
        const none = (await as(officer).get('/reports/payments')).body.data.summary.gatewayFee;
        expect(none).toMatchObject({ estimated: 0, notSetCount: 3 });
    });
    it('money held for review is shown apart from income, and a paid payment with no record is flagged', async () => {
        const d = (await as(officer).get('/reports/payments')).body.data;
        expect(d.held.reviewTotal).toBe(1000);
        expect(d.lines.map((l: { id: string }) => l.id)).not.toContain('pHeld');
        expect(d.reconciliation.unapplied.map((u: { id: string }) => u.id)).toEqual(['pLost']);
    });
    it('shows what each organisation is owed, what was paid out, and what is still owed by churches', async () => {
        const d = (await as(officer).get('/reports/payments')).body.data;
        expect(d.organisations[0]).toMatchObject({
            name: 'Conference',
            paidIn: 6000,
            portalFee: 500,
            owed: 5500,
            balance: 5500,
        });
        expect(d.outstanding[0]).toMatchObject({ church: 'Calvary B.C', dues: 5000, examFees: 1500 });
    });
    it('lists who owes what: the church dues, each member exam fee, each programme fee', async () => {
        const d = (await as(officer).get('/reports/payments')).body.data;
        const calvary = d.outstanding.find((o: { church: string }) => o.church === 'Calvary B.C');
        const dues = calvary.items.find((i: { kind: string }) => i.kind === 'DUES');
        expect(dues).toMatchObject({
            who: 'Calvary B.C',
            what: 'Annual dues 2026',
            due: 20000,
            paid: 15000,
            owed: 5000,
        });
        expect(dues.examsOpen).toBe(true); // 15,000 of 20,000 is past half
        const total = calvary.items.reduce((sum: number, i: { owed: number }) => sum + i.owed, 0);
        expect(total).toBe(calvary.total);
        expect(calvary.items.filter((i: { kind: string }) => i.kind === 'EXAM_FEE')[0].who).toMatch(/\(RA\/1\)/);
    });
    it('a payment where the payer covered the charge nets to the price; the gateway charge is worked out by method', async () => {
        db.tables.online_payments.push({
            id: 'pFee',
            purpose: 'DUES',
            status: 'PAID',
            amount: 10000,
            payerFee: 152.29,
            payMethod: 'TRANSFER',
            churchId: 'c1',
            payerId: 'u1',
            paidAt: '2026-12-15T10:00:00Z',
            createdAt: '2026-12-15T10:00:00Z',
        });
        const d = (await as(officer).get('/reports/payments?stream=DUES&method=ONLINE')).body.data;
        const line = d.lines.find((l: { id: string }) => l.id === 'pFee');
        expect(line).toMatchObject({
            gross: 10000,
            payerFee: 152.29,
            gatewayFee: 152.29,
            gatewayFeeSource: 'ESTIMATE',
        });
        expect(d.summary.byStream.DUES.payerFee).toBeGreaterThanOrEqual(152.29);
        // at the gateway: what the payer paid (price + charge) less its charge
        const before = (await as(officer).get('/reports/payments')).body.data.withdrawals.position;
        expect(before.received).toBeGreaterThanOrEqual(10152.29);
    });
    it('filters by stream, method and date range', async () => {
        const dues = (await as(officer).get('/reports/payments?stream=DUES&method=MANUAL')).body.data;
        expect(dues.lines).toHaveLength(1);
        const dec = (await as(officer).get('/reports/payments?from=2026-12-01&to=2026-12-31')).body.data;
        expect(dec.lines.map((l: { id: string }) => l.id)).not.toContain('dp2');
        expect((await as(officer).get('/reports/payments?from=nonsense')).status).toBe(400);
    });
    it('is for the association only, and only the system admin changes the rate or a fee', async () => {
        expect((await as({ id: 'c', role: 'CHURCH_ADMIN' }).get('/reports/payments')).status).toBe(403);
        expect((await as({ id: 'a', role: 'ORG_ADMIN' }).get('/reports/payments')).status).toBe(403);
        const rule = { percent: 2, flat: 0, cap: null };
        expect((await as(officer).put('/reports/payments/rule', rule)).status).toBe(403);
        expect((await as(sysadmin).put('/reports/payments/rule', rule)).status).toBe(200);
        expect(db.tables.payment_settings[0]).toMatchObject({ gatewayPercent: 2, gatewayFlat: 0 });
        expect((await as(officer).patch('/reports/payments/p1/gateway-fee', { gatewayFee: 80 })).status).toBe(403);
        expect((await as(sysadmin).patch('/reports/payments/p1/gateway-fee', { gatewayFee: 80 })).status).toBe(200);
        expect((await as(sysadmin).patch('/reports/payments/pHeld/gateway-fee', { gatewayFee: 80 })).status).toBe(400);
        const line = (await as(officer).get('/reports/payments')).body.data.lines.find(
            (l: { id: string }) => l.id === 'p1',
        );
        expect(line).toMatchObject({ gatewayFee: 80, gatewayFeeSource: 'MANUAL' });
    });
});

describe('withdrawals to the bank', () => {
    const body = { withdrawnAt: '2026-12-20T10:00:00.000Z', amount: 1000, fee: 50, reference: 'WD-1' };
    it('only the system admin records or removes them, and each is audited', async () => {
        expect((await as(officer).post('/reports/withdrawals', body)).status).toBe(403);
        const ok = await as(sysadmin).post('/reports/withdrawals', body);
        expect(ok.status).toBe(201);
        expect(db.tables.audit_logs.some((l) => l.action === 'GATEWAY_WITHDRAWAL_ADDED')).toBe(true);
        expect((await as(officer).del(`/reports/withdrawals/${ok.body.data.id}`)).status).toBe(403);
        expect((await as(sysadmin).del(`/reports/withdrawals/${ok.body.data.id}`)).status).toBe(204);
        expect((await as(sysadmin).del(`/reports/withdrawals/${ok.body.data.id}`)).status).toBe(404);
    });
    it('rejects a zero amount and a negative fee', async () => {
        expect((await as(sysadmin).post('/reports/withdrawals', { ...body, amount: 0 })).status).toBe(400);
        expect((await as(sysadmin).post('/reports/withdrawals', { ...body, fee: -1 })).status).toBe(400);
    });
    it('the report lists them for the period and shows what still sits at the gateway', async () => {
        const before = (await as(officer).get('/reports/payments')).body.data.withdrawals.position;
        await as(sysadmin).post('/reports/withdrawals', body);
        await as(sysadmin).post('/reports/withdrawals', {
            ...body,
            withdrawnAt: '2026-10-01T10:00:00.000Z',
            amount: 200,
        });
        const inDec = (await as(officer).get('/reports/payments?from=2026-12-01&to=2026-12-31')).body.data.withdrawals;
        expect(inDec.list).toHaveLength(1);
        expect(inDec.totals).toEqual({ count: 1, withdrawn: 1000, fees: 50 });
        const all = (await as(officer).get('/reports/payments')).body.data.withdrawals;
        expect(all.totals.count).toBe(2);
        expect(all.position.withdrawn).toBe(1200);
        expect(all.position.atGateway).toBe(Math.round((before.atGateway - 1200 - 100) * 100) / 100);
    });
});

describe('gatewayPosition', () => {
    it('is received minus charges minus withdrawals and their fees', async () => {
        const { gatewayPosition } = await import('../src/domain/paymentReport.js');
        expect(gatewayPosition([{ amount: 500, fee: 7.5 }], [])).toMatchObject({ atGateway: 492.5 });
        expect(
            gatewayPosition(
                [
                    { amount: 500, fee: 7.5 },
                    { amount: 100, fee: null },
                ],
                [{ amount: 442.5, fee: 50 }],
            ),
        ).toEqual({ received: 600, charges: 7.5, withdrawn: 442.5, withdrawalFees: 50, atGateway: 100 });
    });
});
