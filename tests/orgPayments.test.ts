import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';
import { total } from './helpers/fees.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));
vi.mock('../src/services/bachs.service.js', async (orig) => ({
    ...(await orig<typeof import('../src/services/bachs.service.js')>()),
    createCheckout: vi.fn(),
    getCheckout: vi.fn(),
}));
vi.mock('../src/middleware/authMiddleware.js', async (orig) => {
    const m = await orig<typeof import('../src/middleware/authMiddleware.js')>();
    const { membershipsOf } = await import('../src/services/orgMembership.service.js');
    const { isOrgRole } = await import('../src/domain/roles.js');
    return {
        ...m,
        protect: async (req: express.Request, _res: express.Response, next: express.NextFunction) => {
            req.user = testUser(JSON.parse(String(req.headers['x-user'])));
            if (isOrgRole(req.user.role)) {
                const ms = await membershipsOf(req.user.id);
                req.user.orgAdminOf = ms.admin;
                req.user.orgMemberOf = ms.member;
            }
            next();
        },
    };
});

const bachs = await import('../src/services/bachs.service.js');
const examRoutes = (await import('../src/routes/exam.routes.js')).default;
const orgRoutes = (await import('../src/routes/organisation.routes.js')).default;
const accountCtrl = await import('../src/controllers/account.controller.js');
const payCtrl = await import('../src/controllers/payment.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const createCheckout = vi.mocked(bachs.createCheckout);
const getCheckout = vi.mocked(bachs.getCheckout);
const SECRET = 'whsec_unit_test_secret';

const app = express();
app.use(express.json());
app.use('/exams', examRoutes);
app.use('/organisations', orgRoutes);
app.get('/me', (await import('../src/middleware/authMiddleware.js')).protect, accountCtrl.getMe);
app.get('/payments/:id/receipt', (await import('../src/middleware/authMiddleware.js')).protect, payCtrl.getReceipt);
app.use(errorHandler);
const hook = express();
hook.post('/hook', express.raw({ type: '*/*' }), payCtrl.bachsWebhook);
hook.use(errorHandler);

const as = (user: Record<string, unknown>) => {
    const h = { 'x-user': JSON.stringify(user) };
    return {
        get: (u: string) => request(app).get(u).set(h),
        post: (u: string, b: object = {}) => request(app).post(u).set(h).send(b),
        patch: (u: string, b: object = {}) => request(app).patch(u).set(h).send(b),
        delete: (u: string) => request(app).delete(u).set(h),
    };
};
let ev = 0;
const deliver = (checkoutId: string, reference: string, id = `evt_${++ev}`) => {
    const body = JSON.stringify({
        id,
        type: 'collection.succeeded',
        created_at: new Date().toISOString(),
        organization_id: 'a',
        data: { checkout_id: checkoutId, reference, charge_id: `ch_${id}` },
    });
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
    return request(hook)
        .post('/hook')
        .set('Content-Type', 'application/json')
        .set('X-Bachs-Signature-V2', `t=${t},v1=${sig}`)
        .send(body);
};
/** Bachs confirms the latest checkout for exactly what it was made for. */
const settleLatest = async () => {
    const pay = db.tables.online_payments[db.tables.online_payments.length - 1];
    const chk = String(pay.checkoutId);
    getCheckout.mockResolvedValue({
        checkout_id: chk,
        checkout_url: '',
        status: 'completed',
        reference: pay.id as string,
        amount: (Number(pay.amount) + Number(pay.payerFee ?? 0)).toFixed(2),
        currency: 'NGN',
    });
    return deliver(chk, pay.id as string);
};

const sysadmin = { id: 's1', role: 'SYSTEM_ADMIN' };
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const adminA = { id: 'aa', role: 'ORG_ADMIN' };
const adminB = { id: 'ab', role: 'ORG_ADMIN' };
const outsider = { id: 'xa', role: 'EXTERNAL' };
const outsider2 = { id: 'xa2', role: 'EXTERNAL' };
const outsiderB = { id: 'xb', role: 'EXTERNAL' };

let n = 0;
beforeEach(() => {
    n = 0;
    createCheckout.mockReset();
    getCheckout.mockReset();
    createCheckout.mockImplementation(async (i) => ({
        checkout_id: `chk_${++n}`,
        checkout_url: `https://checkout.example/c/${n}`,
        status: 'open',
        reference: i.reference,
        amount: i.amount,
        currency: i.currency,
    }));
    const q = (id: string, examId: string) => ({
        id,
        examId,
        text: 'Q',
        options: JSON.stringify(['a', 'b', 'c', 'd']),
        correctOption: 0,
        points: 1,
    });
    db = createFakeSupabase({
        organisations: [
            { id: 'A', name: 'Conference', code: 'CONF', status: 'ACTIVE', feePerHead: 300 },
            { id: 'B', name: 'Other', code: 'OTH', status: 'ACTIVE', feePerHead: 0 },
        ],
        organisation_members: [
            { id: 'm1', organisationId: 'A', userId: 'aa', memberRole: 'ADMIN' },
            { id: 'm2', organisationId: 'B', userId: 'ab', memberRole: 'ADMIN' },
            { id: 'm3', organisationId: 'A', userId: 'xa', memberRole: 'PARTICIPANT' },
            { id: 'm4', organisationId: 'A', userId: 'xa2', memberRole: 'PARTICIPANT' },
            { id: 'm5', organisationId: 'B', userId: 'xb', memberRole: 'PARTICIPANT' },
        ],
        users: [
            { id: 'xa', firstName: 'Tola', lastName: 'Ade', raNumber: 'EXT/CONF/2026/0001', role: 'EXTERNAL' },
            { id: 'xa2', firstName: 'Bayo', lastName: 'Eze', raNumber: 'EXT/CONF/2026/0002', role: 'EXTERNAL' },
        ],
        exams: [
            {
                id: 'paid',
                title: 'Leadership',
                status: 'PUBLISHED',
                organisationId: 'A',
                rankId: null,
                ranks: null,
                fee: 2500,
                questionCount: 2,
                duration: 30,
                passMark: 50,
            },
            {
                id: 'free',
                title: 'Intro',
                status: 'PUBLISHED',
                organisationId: 'A',
                rankId: null,
                ranks: null,
                fee: null,
                questionCount: 2,
                duration: 30,
                passMark: 50,
            },
            {
                id: 'otherOrg',
                title: 'Elsewhere',
                status: 'PUBLISHED',
                organisationId: 'B',
                rankId: null,
                ranks: null,
                fee: 1000,
                questionCount: 2,
                duration: 30,
                passMark: 50,
            },
        ],
        questions: [q('q1', 'paid'), q('q2', 'paid'), q('q3', 'free'), q('q4', 'free')],
        exam_attempts: [],
        exam_entries: [],
        org_ledger: [],
        online_payments: [],
        payment_events: [],
        audit_logs: [],
        notifications: [],
        exam_fees: [],
        dues_years: [],
        church_dues: [],
        exam_fee_rates: [],
        ranks: [],
        programme_registrations: [],
    });
});

describe('paying for an organisation exam', () => {
    it('a priced exam shows what it costs and blocks starting until paid; a free one does not', async () => {
        const list = (await as(outsider).get('/exams/published')).body.data.exams;
        const paid = list.find((e: { id: string }) => e.id === 'paid');
        expect(paid.access).toMatchObject({ ok: false, needs: 'ORG_EXAM', amount: 2500, examId: 'paid' });
        expect(list.find((e: { id: string }) => e.id === 'free').access.ok).toBe(true);
        const start = await as(outsider).post('/exams/paid/attempt');
        expect(start.status).toBe(402);
        expect(start.body.message).toMatch(/2,500/);
        expect((await as(outsider).post('/exams/free/attempt')).status).toBe(201);
    });

    it('checkout charges the exam price, with our fee and their share fixed by the server', async () => {
        const res = await as(outsider).post('/exams/paid/pay', { amount: 1 });
        expect(res.status).toBe(201);
        expect(res.body.data.amount).toBe(2500);
        expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining({ amount: total(2500) }));
        expect(db.tables.online_payments[0]).toMatchObject({
            purpose: 'ORG_EXAM',
            organisationId: 'A',
            platformFee: 300,
            orgAmount: 2200,
            payerId: 'xa',
        });
        expect(db.tables.exam_entries[0]).toMatchObject({
            examId: 'paid',
            userId: 'xa',
            status: 'PENDING',
            amount: 2500,
        });
    });

    it('a confirmed payment unlocks the exam and credits the organisation its share, once', async () => {
        await as(outsider).post('/exams/paid/pay');
        expect((await settleLatest()).status).toBe(200);
        expect(db.tables.exam_entries[0]).toMatchObject({ status: 'PAID' });
        expect(db.tables.org_ledger).toHaveLength(1);
        expect(db.tables.org_ledger[0]).toMatchObject({ organisationId: 'A', kind: 'CHARGE', amount: 2200 });
        const pay = db.tables.online_payments[0];
        await deliver(String(pay.checkoutId), pay.id as string); // the same payment again, a new event
        await deliver(String(pay.checkoutId), pay.id as string, 'evt_dup');
        expect(db.tables.org_ledger).toHaveLength(1);
        expect((await as(outsider).post('/exams/paid/attempt')).status).toBe(201);
        const list = (await as(outsider).get('/exams/published')).body.data.exams;
        expect(list.find((e: { id: string }) => e.id === 'paid').access.ok).toBe(true);
    });

    it('a half-finished settle is completed by the redelivery without crediting twice', async () => {
        await as(outsider).post('/exams/paid/pay');
        const pay = db.tables.online_payments[0];
        // the entry got marked paid, then the process died before the ledger credit
        db.tables.exam_entries[0].status = 'PAID';
        db.tables.exam_entries[0].paymentId = pay.id;
        await settleLatest();
        expect(db.tables.org_ledger).toHaveLength(1);
        expect(db.tables.online_payments[0].status).toBe('PAID');
    });

    it('a payment for the wrong amount is held for review and credits nobody', async () => {
        await as(outsider).post('/exams/paid/pay');
        const pay = db.tables.online_payments[0];
        getCheckout.mockResolvedValue({
            checkout_id: 'chk_1',
            checkout_url: '',
            status: 'completed',
            reference: pay.id as string,
            amount: '1000.00',
            currency: 'NGN',
        });
        await deliver('chk_1', pay.id as string);
        expect(db.tables.online_payments[0].status).toBe('REVIEW');
        expect(db.tables.org_ledger).toHaveLength(0);
        expect(db.tables.exam_entries[0].status).toBe('PENDING');
    });

    it('paying twice for the same exam: the second payment is held for refund, not credited', async () => {
        await as(outsider).post('/exams/paid/pay');
        const first = db.tables.online_payments[0];
        await as(outsider).post('/exams/paid/pay'); // opened a second checkout before the first settled
        const second = db.tables.online_payments[1];
        await settleLatest(); // second settles first
        getCheckout.mockResolvedValue({
            checkout_id: String(first.checkoutId),
            checkout_url: '',
            status: 'completed',
            reference: first.id as string,
            amount: total(2500),
            currency: 'NGN',
        });
        await deliver(String(first.checkoutId), first.id as string);
        expect(second.status === 'PAID' || db.tables.online_payments[1].status === 'PAID').toBe(true);
        expect(db.tables.online_payments[0].status).toBe('REVIEW');
        expect(db.tables.org_ledger).toHaveLength(1);
        expect((await as(outsider).post('/exams/paid/pay')).status).toBe(400); // already paid
    });

    it("cannot pay for a free exam, another organisation's exam, or an association exam", async () => {
        expect((await as(outsider).post('/exams/free/pay')).status).toBe(400);
        expect((await as(outsider).post('/exams/otherOrg/pay')).status).toBe(404);
        expect((await as(outsider).post('/exams/nope/pay')).status).toBe(404);
        expect(createCheckout).not.toHaveBeenCalled();
    });

    it("one candidate's payment does not unlock the exam for another", async () => {
        await as(outsider).post('/exams/paid/pay');
        await settleLatest();
        expect((await as(outsider2).post('/exams/paid/attempt')).status).toBe(402);
    });

    it('the payer can open the receipt', async () => {
        await as(outsider).post('/exams/paid/pay');
        await settleLatest();
        const id = db.tables.online_payments[0].id;
        const res = await as(outsider).get(`/payments/${id}/receipt`);
        expect(res.status).toBe(200);
        expect(res.body.data.lines[0].description).toMatch(/Leadership/);
        expect((await as(outsider2).get(`/payments/${id}/receipt`)).status).toBe(403);
    });
});

describe('prices', () => {
    it('an organisation admin cannot set a price below the portal fee, free is fine', async () => {
        const low = await as(adminA).post('/exams', { title: 'Cheap', duration: 30, passMark: 50, fee: 100 });
        expect(low.status).toBe(400);
        expect(low.body.message).toMatch(/at least ₦300/);
        expect(
            (await as(adminA).post('/exams', { title: 'Free one', duration: 30, passMark: 50, fee: 0 })).status,
        ).toBe(201);
        const ok = await as(adminA).post('/exams', { title: 'Priced', duration: 30, passMark: 50, fee: 1500 });
        expect(ok.body.data.exam).toMatchObject({ fee: 1500, organisationId: 'A' });
        expect((await as(adminA).patch(`/exams/${ok.body.data.exam.id}`, { fee: 200 })).status).toBe(400);
        expect((await as(adminA).patch(`/exams/${ok.body.data.exam.id}`, { fee: 2000 })).status).toBe(200);
    });
});

describe('what each organisation is owed', () => {
    const payOne = async (who: Record<string, unknown>) => {
        await as(who).post('/exams/paid/pay');
        await settleLatest();
    };
    it('the balance is the shares of paid exams; fees and gross are reported separately', async () => {
        await payOne(outsider);
        await payOne(outsider2);
        const res = await as(adminA).get('/organisations/A/money');
        expect(res.status).toBe(200);
        expect(res.body.data.summary).toMatchObject({
            candidatesPaid: 2,
            gross: 5000,
            platformFees: 600,
            earned: 4400,
            paidOut: 0,
            balance: 4400,
        });
        expect(res.body.data.payments).toHaveLength(2);
        expect(res.body.data.payments[0]).toMatchObject({
            exam: 'Leadership',
            amount: 2500,
            platformFee: 300,
            orgAmount: 2200,
        });
    });
    it('only that organisation (or the system admin) can see its money', async () => {
        await payOne(outsider);
        expect((await as(adminB).get('/organisations/A/money')).status).toBe(404);
        expect((await as(outsider).get('/organisations/A/money')).status).toBe(403);
        expect((await as(officer).get('/organisations/A/money')).status).toBe(403);
        expect((await as(sysadmin).get('/organisations/A/money')).status).toBe(200);
        expect((await as(adminB).get('/organisations/B/money')).body.data.summary.balance).toBe(0);
    });
    it('the system admin records payouts that reduce the balance, never beyond it', async () => {
        await payOne(outsider);
        expect((await as(officer).post('/organisations/A/payouts', { amount: 100, reference: 'TRF1' })).status).toBe(
            403,
        );
        expect((await as(adminA).post('/organisations/A/payouts', { amount: 100, reference: 'TRF1' })).status).toBe(
            403,
        );
        const over = await as(sysadmin).post('/organisations/A/payouts', { amount: 2201, reference: 'TRF1' });
        expect(over.status).toBe(400);
        const ok = await as(sysadmin).post('/organisations/A/payouts', {
            amount: 2000,
            reference: 'TRF-9',
            note: 'Dec',
        });
        expect(ok.status).toBe(201);
        expect(ok.body.data.balance).toBe(200);
        const money = (await as(adminA).get('/organisations/A/money')).body.data;
        expect(money.summary).toMatchObject({ earned: 2200, paidOut: 2000, balance: 200 });
        expect(money.payouts[0]).toMatchObject({ amount: 2000, reference: 'TRF-9' });
        expect(db.tables.audit_logs.some((l) => l.action === 'ORG_PAYOUT')).toBe(true);
    });
    it('a double-click or retry with the same key records the payout once', async () => {
        await payOne(outsider);
        const body = { amount: 1000, reference: 'TRF-1', idempotencyKey: 'form-key-0001' };
        const first = await as(sysadmin).post('/organisations/A/payouts', body);
        const again = await as(sysadmin).post('/organisations/A/payouts', body);
        expect(first.status).toBe(201);
        expect(again.status).toBe(201);
        expect(again.body.data).toMatchObject({ balance: 1200, duplicate: true });
        expect(db.tables.org_ledger.filter((l) => l.kind === 'PAYOUT')).toHaveLength(1);
        expect(db.tables.audit_logs.filter((l) => l.action === 'ORG_PAYOUT')).toHaveLength(1);
    });
    it('payouts sent at the same moment cannot pay out more than is owed', async () => {
        await payOne(outsider); // owed 2,200
        const sends = await Promise.all(
            [1, 2, 3].map((i) =>
                as(sysadmin).post('/organisations/A/payouts', {
                    amount: 1000,
                    reference: `TRF-${i}`,
                    idempotencyKey: `race-key-000${i}`,
                }),
            ),
        );
        expect(sends.filter((r) => r.status === 201)).toHaveLength(2);
        expect(sends.filter((r) => r.status === 400)).toHaveLength(1);
        const paid = db.tables.org_ledger.filter((l) => l.kind === 'PAYOUT').reduce((t, l) => t - Number(l.amount), 0);
        expect(paid).toBe(2000);
    });
    it("the association sees every organisation's balance and its own earnings by month", async () => {
        await payOne(outsider);
        await as(outsiderB).post('/exams/otherOrg/pay');
        await settleLatest();
        const list = (await as(officer).get('/organisations')).body.data.organisations;
        const a = list.find((o: { id: string }) => o.id === 'A');
        const b = list.find((o: { id: string }) => o.id === 'B');
        expect(a.money).toMatchObject({ balance: 2200, platformFees: 300 });
        expect(b.money).toMatchObject({ balance: 1000, platformFees: 0 });
        const earn = (await as(officer).get('/organisations/earnings')).body.data;
        expect(earn.totalFees).toBe(300);
        expect(earn.months[0]).toMatchObject({ candidates: 2, gross: 3500, fees: 300 });
        expect((await as(adminA).get('/organisations/earnings')).status).toBe(403);
    });
});

describe('clearing questions and deleting organisations', () => {
    it("an organisation admin can clear their exam's questions to upload a new set", async () => {
        const res = await as(adminA).delete('/exams/free/questions');
        expect(res.status).toBe(200);
        expect(res.body.data.removed).toBe(2);
        expect(db.tables.questions.filter((q) => q.examId === 'free')).toHaveLength(0);
        expect(db.tables.questions.filter((q) => q.examId === 'paid')).toHaveLength(2);
        expect(db.tables.audit_logs.some((l) => l.action === 'CLEAR_QUESTIONS')).toBe(true);
    });
    it("is refused once someone has sat the exam, and for another organisation's admin", async () => {
        db.tables.exam_attempts.push({ id: 'at1', examId: 'free', userId: 'xa' });
        const sat = await as(adminA).delete('/exams/free/questions');
        expect(sat.status).toBe(409);
        expect(sat.body.message).toMatch(/already sat/);
        expect(db.tables.questions.filter((q) => q.examId === 'free')).toHaveLength(2);
        expect((await as(adminB).delete('/exams/paid/questions')).status).toBe(404);
        expect((await as(outsider).delete('/exams/paid/questions')).status).toBe(403);
        expect(db.tables.questions.filter((q) => q.examId === 'paid')).toHaveLength(2);
    });
    it('deleting one question only works through its own exam', async () => {
        await as(adminA).delete('/exams/free/questions/q1'); // q1 belongs to the "paid" exam
        expect(db.tables.questions.some((q) => q.id === 'q1')).toBe(true);
        await as(adminA).delete('/exams/paid/questions/q1');
        expect(db.tables.questions.some((q) => q.id === 'q1')).toBe(false);
    });

    it('the system admin deletes an organisation that never handled money, with its exams and accounts', async () => {
        db.tables.users.push(
            { id: 'ab', firstName: 'Ola', lastName: 'B', raNumber: 'EXT/OTH/2026/0001', role: 'ORG_ADMIN' },
            { id: 'xb', firstName: 'Sam', lastName: 'B', raNumber: 'EXT/OTH/2026/0002', role: 'EXTERNAL' },
        );
        expect((await as(adminB).delete('/organisations/B')).status).toBe(403);
        expect((await as(officer).delete('/organisations/B')).status).toBe(403);
        const res = await as(sysadmin).delete('/organisations/B');
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ exams: 1, accountsRemoved: 2 });
        expect(db.tables.organisations.map((o) => o.id)).toEqual(['A']);
        expect(db.tables.exams.some((e) => e.id === 'otherOrg')).toBe(false);
        expect(db.tables.exams.some((e) => e.id === 'paid')).toBe(true); // organisation A is untouched
        expect(db.tables.users.some((u) => u.id === 'xb' || u.id === 'ab')).toBe(false);
        expect(db.tables.audit_logs.some((l) => l.action === 'ORG_DELETE')).toBe(true);
    });
    it('keeps an organisation that has payments or results', async () => {
        await as(outsider).post('/exams/paid/pay');
        await settleLatest();
        const paid = await as(sysadmin).delete('/organisations/A');
        expect(paid.status).toBe(409);
        expect(paid.body.message).toMatch(/payments on record/);
        db.tables.organisations.push({ id: 'C', name: 'Third', code: 'THR', status: 'ACTIVE', feePerHead: 0 });
        db.tables.exams.push({ id: 'cx', title: 'C exam', status: 'PUBLISHED', organisationId: 'C', fee: null });
        db.tables.exam_attempts.push({ id: 'at9', examId: 'cx', userId: 'xa' });
        const sat = await as(sysadmin).delete('/organisations/C');
        expect(sat.status).toBe(409);
        expect(sat.body.message).toMatch(/sat/);
        expect(db.tables.organisations).toHaveLength(3);
    });
});

describe('publishing an organisation exam and the organisation badge', () => {
    it('an organisation exam publishes with fewer than 50 questions, an association exam still needs 50', async () => {
        const created = await as(adminA).post('/exams', {
            title: 'Small',
            duration: 30,
            passMark: 50,
            questionCount: 2,
        });
        const id = created.body.data.exam.id;
        const none = await as(adminA).patch(`/exams/${id}/status`, { status: 'PUBLISHED' });
        expect(none.status).toBe(400);
        expect(none.body.message).toMatch(/at least one question/);
        db.tables.questions.push(
            { id: 'n1', examId: id, text: 'Q', options: '[]', correctOption: 0, points: 1 },
            { id: 'n2', examId: id, text: 'Q', options: '[]', correctOption: 0, points: 1 },
        );
        expect((await as(adminA).patch(`/exams/${id}/status`, { status: 'PUBLISHED' })).status).toBe(200);
        expect(db.tables.exams.find((e) => e.id === id)?.status).toBe('PUBLISHED');
    });
    it('it still needs enough questions for what each candidate is given', async () => {
        const created = await as(adminA).post('/exams', { title: 'Big', duration: 30, passMark: 50, questionCount: 5 });
        const id = created.body.data.exam.id;
        db.tables.questions.push({ id: 'm1', examId: id, text: 'Q', options: '[]', correctOption: 0, points: 1 });
        const res = await as(adminA).patch(`/exams/${id}/status`, { status: 'PUBLISHED' });
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/5 questions, but only 1/);
    });
    it('shows an organisation account its organisation and role as a badge', async () => {
        const admin = (await as(adminA).get('/me')).body.data.user;
        expect(admin.organisations).toEqual([{ id: 'A', name: 'Conference', code: 'CONF', memberRole: 'ADMIN' }]);
        const candidate = (await as(outsider).get('/me')).body.data.user;
        expect(candidate.organisations).toEqual([
            { id: 'A', name: 'Conference', code: 'CONF', memberRole: 'PARTICIPANT' },
        ]);
        expect((await as(officer).get('/me')).body.data.user.organisations).toBeUndefined();
    });
});

describe('ranks in an organisation', () => {
    const ranks = [
        { id: 'r3', name: 'Senior Intern', level: 3 },
        { id: 'r4', name: 'Envoy', level: 4 },
        { id: 'r5', name: 'Special Envoy', level: 5 },
    ];
    const rankedExam = (id: string, r: (typeof ranks)[number]) => ({
        id,
        title: r.name,
        status: 'PUBLISHED',
        organisationId: 'A',
        rankId: r.id,
        ranks: r,
        fee: null,
        questionCount: 2,
        duration: 30,
        passMark: 50,
        resultsReleased: true,
    });
    beforeEach(() => {
        db.tables.ranks = ranks.map((r) => ({ ...r }));
        db.tables.exams.push(rankedExam('e4', ranks[1]), rankedExam('e5', ranks[2]));
    });
    const ids = (r: { body: { data: { exams: { id: string }[] } } }) => r.body.data.exams.map((e) => e.id).sort();

    it('a candidate sees only the exam for their next rank, plus exams open to everyone', async () => {
        const dean3 = (await as({ ...outsider, ranks: { level: 3 } }).get('/exams/published')) as never;
        expect(ids(dean3)).toEqual(['e4', 'free', 'paid']);
        const unranked = (await as({ ...outsider, ranks: null }).get('/exams/published')) as never;
        expect(ids(unranked)).toEqual(['free', 'paid']);
    });
    it('an organisation admin can make an exam for a rank, or clear it again', async () => {
        const made = await as(adminA).post('/exams', {
            title: 'Envoy test',
            duration: 30,
            passMark: 50,
            questionCount: 5,
            rankId: '11111111-1111-4111-8111-111111111111',
        });
        expect(made.status).toBe(400); // no such rank
        db.tables.ranks.push({ id: '11111111-1111-4111-8111-111111111111', name: 'Dean', level: 7 });
        const ok = await as(adminA).post('/exams', {
            title: 'Dean test',
            duration: 30,
            passMark: 50,
            questionCount: 5,
            rankId: '11111111-1111-4111-8111-111111111111',
        });
        expect(ok.status).toBe(201);
        expect(ok.body.data.exam.rankId).toBe('11111111-1111-4111-8111-111111111111');
        const cleared = await as(adminA).patch(`/exams/${ok.body.data.exam.id}`, { rankId: null });
        expect(cleared.body.data.exam.rankId).toBeNull();
    });
    it('only an admin of the organisation changes a candidate’s rank, and only an outside candidate’s', async () => {
        const url = '/organisations/A/participants/xa';
        const r = '22222222-2222-4222-8222-222222222222';
        db.tables.ranks.push({ id: r, name: 'Intern', level: 2 });
        expect((await as(adminB).patch(url, { rankId: r })).status).toBe(404); // not their organisation
        expect((await as(outsider).patch(url, { rankId: r })).status).toBe(403);
        expect((await as(adminA).patch(url, { rankId: r })).status).toBe(200);
        expect(db.tables.users.find((u) => u.id === 'xa')?.rankId).toBe(r);
    });
    it('promotes outside candidates who passed, once, and the association run ignores them', async () => {
        db.tables.users.find((u) => u.id === 'xa')!.rankId = 'r3';
        db.tables.attempts = [];
        db.tables.exam_attempts.push({
            id: 'at1',
            userId: 'xa',
            examId: 'e4',
            status: 'SUBMITTED',
            passed: true,
            assessedAt: '2026-01-01',
            isWithheld: false,
        });
        const { buildPromotionPlan } = await import('../src/services/promotion.service.js');
        expect((await buildPromotionPlan()).lines).toHaveLength(0); // association run never touches them
        const preview = await as(adminA).get('/organisations/A/promotions/preview');
        expect(preview.body.data.promotions.map((p: { toRank: string }) => p.toRank)).toEqual(['Envoy']);
        expect((await as(adminB).post('/organisations/A/promotions')).status).toBe(404);
        expect((await as(adminA).post('/organisations/A/promotions')).body.data.promoted).toBe(1);
        expect(db.tables.users.find((u) => u.id === 'xa')?.rankId).toBe('r4');
        expect((await as(adminA).post('/organisations/A/promotions')).body.data.promoted).toBe(0);
    });
});

describe('removing people', () => {
    it('removing a candidate deletes their login and everything of theirs, as if they never joined', async () => {
        const res = await as(adminA).delete('/organisations/A/participants/xa2');
        expect(res.body.data.outcome).toBe('ERASED');
        expect(db.tables.users.find((u) => u.id === 'xa2')).toBeUndefined();
        expect(db.tables.organisation_members.find((m) => m.userId === 'xa2')).toBeUndefined();
    });
    it('a candidate who has paid is locked out instead, because the money record must stay', async () => {
        db.tables.online_payments.push({ id: 'p1', payerId: 'xa2', status: 'PAID', organisationId: 'A' });
        const res = await as(adminA).delete('/organisations/A/participants/xa2');
        expect(res.body.data.outcome).toBe('LOCKED');
        expect(db.tables.users.find((u) => u.id === 'xa2')?.status).toBe('SUSPENDED');
        expect(db.tables.organisation_members.find((m) => m.userId === 'xa2')).toBeUndefined();
    });
    it('someone who is still in another organisation keeps their account', async () => {
        db.tables.organisation_members.push({
            id: 'm9',
            organisationId: 'B',
            userId: 'xa2',
            memberRole: 'PARTICIPANT',
        });
        const res = await as(adminA).delete('/organisations/A/participants/xa2');
        expect(res.body.data.outcome).toBe('REMOVED');
        expect(db.tables.users.find((u) => u.id === 'xa2')).toBeDefined();
    });
    it('only the system admin removes an organisation admin, and their login goes with them', async () => {
        expect((await as(adminA).delete('/organisations/A/participants/aa')).status).toBe(403);
        expect((await as(adminA).delete('/organisations/A/admins/aa')).status).toBe(403);
        db.tables.users.push({
            id: 'aa',
            firstName: 'Ola',
            lastName: 'Ife',
            raNumber: 'EXT/CONF/2026/0100',
            role: 'ORG_ADMIN',
        });
        const res = await as(sysadmin).delete('/organisations/A/admins/aa');
        expect(res.body.data.outcome).toBe('ERASED');
        expect(db.tables.users.find((u) => u.id === 'aa')).toBeUndefined();
        expect((await as(sysadmin).delete('/organisations/A/admins/xa')).status).toBe(400); // not an admin here
    });
});
