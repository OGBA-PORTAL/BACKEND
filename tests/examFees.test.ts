import { createHmac } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';
import { total } from './helpers/fees.js';

let db: FakeDb;
const flags = { enforce: true };
vi.mock('../src/config/supabase.js', () => ({ supabase: { from: (t: string) => db.from(t) } }));
vi.mock('../src/config/env.js', async (orig) => {
    const m = await orig<typeof import('../src/config/env.js')>();
    return {
        env: new Proxy(m.env, {
            get: (t, k) => (k === 'ENFORCE_EXAM_PAYMENTS' ? flags.enforce : t[k as keyof typeof t]),
        }),
    };
});
vi.mock('../src/services/bachs.service.js', async (orig) => ({
    ...(await orig<typeof import('../src/services/bachs.service.js')>()),
    createCheckout: vi.fn(),
    getCheckout: vi.fn(),
}));

const bachs = await import('../src/services/bachs.service.js');
const feeCtrl = await import('../src/controllers/examFee.controller.js');
const payCtrl = await import('../src/controllers/payment.controller.js');
const duesCtrl = await import('../src/controllers/dues.controller.js');
const attempts = await import('../src/controllers/attempt.controller.js');
const exams = await import('../src/controllers/exam.controller.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const createCheckout = vi.mocked(bachs.createCheckout);
const getCheckout = vi.mocked(bachs.getCheckout);
const SECRET = 'whsec_unit_test_secret';

const as = (user: Record<string, unknown>) => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = testUser(user);
        next();
    });
    app.get('/fees', feeCtrl.list);
    app.get('/fee-status', feeCtrl.statuses);
    app.get('/fees-paid', feeCtrl.paid);
    app.get('/payments/mine', payCtrl.listMine);
    app.get('/payments/:id/receipt', payCtrl.getReceipt);
    app.post('/pay', feeCtrl.pay);
    app.post('/record', feeCtrl.record);
    app.patch('/fees/:userId/allow', feeCtrl.allow);
    app.patch('/dues-rows/:rowId/allow-exams', duesCtrl.allowExams);
    app.post('/payments/dues/:id', payCtrl.startFor('DUES'));
    app.patch('/rates/:id', feeCtrl.changeRate);
    app.post('/exams/:examId/attempt', attempts.startAttemptByExamId);
    app.get('/published', exams.getPublishedExams);
    app.use(errorHandler);
    return app;
};
const hook = () => {
    const app = express();
    app.post('/hook', express.raw({ type: '*/*' }), payCtrl.bachsWebhook);
    app.use(errorHandler);
    return app;
};
const deliver = (event: object) => {
    const body = JSON.stringify(event);
    const t = Math.floor(Date.now() / 1000);
    const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
    return request(hook())
        .post('/hook')
        .set('Content-Type', 'application/json')
        .set('X-Bachs-Signature-V2', `t=${t},v1=${sig}`)
        .send(body);
};

const rank = (id: string, name: string, level: number) => ({ id, name, level });
const R = {
    r3: rank('r3', 'Senior Intern', 3),
    r7: rank('r7', 'Dean', 7),
};
const member = (id: string, churchId: string, ranks: { name: string; level: number } | null, extra = {}) => ({
    id,
    firstName: id,
    lastName: 'Z',
    raNumber: `RA/${id}`,
    churchId,
    role: 'RA',
    status: 'ACTIVE',
    rankId: ranks ? `r${ranks.level}` : null,
    ranks,
    ...extra,
});
const admin1 = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const sysadmin = { id: 's1', role: 'SYSTEM_ADMIN' };

let n = 0;
beforeEach(() => {
    n = 0;
    flags.enforce = true;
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
    db = createFakeSupabase({
        churches: [
            { id: 'c1', name: 'Alpha' },
            { id: 'c2', name: 'Beta' },
        ],
        ranks: [
            rank('r1', 'Assistant Intern', 1),
            rank('r2', 'Intern', 2),
            R.r3,
            rank('r4', 'Envoy', 4),
            rank('r7', 'Dean', 7),
            rank('r8', 'Ambassador', 8),
            rank('r10', 'Ambassador Plenipotentiary', 10),
        ],
        exam_fee_rates: [
            { id: 'f1', category: 'JUNIOR', label: 'Junior', minLevel: 1, maxLevel: 3, amount: 2000 },
            { id: 'f2', category: 'INTERMEDIATE', label: 'Intermediate', minLevel: 4, maxLevel: 7, amount: 3000 },
            { id: 'f3', category: 'SENIOR', label: 'Senior', minLevel: 8, maxLevel: 999, amount: 5000 },
        ],
        users: [
            member('new', 'c1', null), // no rank: sits Assistant Intern (Junior, 2000)
            member('si', 'c1', R.r3), // Senior Intern: sits Envoy (Intermediate, 3000)
            member('dean', 'c1', R.r7), // Dean: sits Ambassador (Senior, 5000)
            member('top', 'c1', { name: 'Ambassador Plenipotentiary', level: 10 }), // last rank: no exam
            member('away', 'c2', null),
            member('sus', 'c1', null, { status: 'SUSPENDED' }),
        ],
        exam_fees: [],
        online_payments: [],
        payment_events: [],
        dues_years: [],
        church_dues: [],
        exams: [],
        exam_attempts: [],
        questions: [],
        audit_logs: [],
        notifications: [],
    });
});

const fees = () => db.tables.exam_fees;

describe('exam fee list', () => {
    it('shows a church its members with the category and fee of their next exam', async () => {
        const res = await request(as(admin1)).get('/fees');
        expect(res.status).toBe(200);
        const by = Object.fromEntries(res.body.data.rows.map((r: { id: string }) => [r.id, r]));
        expect(by.new).toMatchObject({ nextLevel: 1, category: 'JUNIOR', amount: 2000, status: 'UNPAID' });
        expect(by.si).toMatchObject({ nextLevel: 4, category: 'INTERMEDIATE', amount: 3000 });
        expect(by.dean).toMatchObject({ nextLevel: 8, category: 'SENIOR', amount: 5000 });
        expect(by.top).toMatchObject({ status: 'NO_EXAM' });
        expect(by.away).toBeUndefined(); // another church
        expect(by.sus).toBeUndefined(); // not active
        expect(res.body.data.summary).toMatchObject({ unpaid: 3, owed: 10000 });
    });
    it('an association officer must choose a church', async () => {
        expect((await request(as(officer)).get('/fees')).status).toBe(400);
        expect((await request(as(officer)).get('/fees').query({ churchId: 'c2' })).status).toBe(200);
    });
});

describe('who has paid', () => {
    it('lists every paid fee of the church, including ones already used up by sitting the exam', async () => {
        const stamp = '2026-12-01T10:00:00.000Z';
        db.tables.exam_fees = [
            {
                id: 'f1',
                userId: 'new',
                churchId: 'c1',
                rankLevel: 1,
                category: 'JUNIOR',
                amount: 2000,
                status: 'PAID',
                paidMethod: 'ONLINE',
                paidAt: stamp,
                attemptId: null,
            },
            {
                id: 'f2',
                userId: 'si',
                churchId: 'c1',
                rankLevel: 4,
                category: 'INTERMEDIATE',
                amount: 3000,
                status: 'PAID',
                paidMethod: 'MANUAL',
                paidAt: stamp,
                attemptId: 'a1',
            },
            {
                id: 'f3',
                userId: 'dean',
                churchId: 'c1',
                rankLevel: 8,
                category: 'SENIOR',
                amount: 5000,
                status: 'PENDING',
                attemptId: null,
            },
            {
                id: 'f4',
                userId: 'away',
                churchId: 'c2',
                rankLevel: 1,
                category: 'JUNIOR',
                amount: 2000,
                status: 'PAID',
                paidMethod: 'ONLINE',
                paidAt: stamp,
                attemptId: null,
            },
        ];
        const res = await request(as(admin1)).get('/fees-paid');
        expect(res.status).toBe(200);
        const ids = res.body.data.rows.map((r: { id: string }) => r.id).sort();
        expect(ids).toEqual(['f1', 'f2']);
        const used = res.body.data.rows.find((r: { id: string }) => r.id === 'f2');
        expect(used).toMatchObject({ used: true, method: 'MANUAL', amount: 3000 });
        expect(res.body.data.summary).toMatchObject({ count: 2, sum: 5000 });
    });
    it('an association officer must choose a church; a member cannot look', async () => {
        expect((await request(as(officer)).get('/fees-paid')).status).toBe(400);
        expect((await request(as(officer)).get('/fees-paid').query({ churchId: 'c2' })).status).toBe(200);
    });
});

describe('paying exam fees for several members at once', () => {
    it('makes one checkout for the total, worked out by the server', async () => {
        const res = await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new', 'si', 'dean'] });
        expect(res.status).toBe(201);
        expect(res.body.data.amount).toBe(10000);
        expect(createCheckout).toHaveBeenCalledWith(expect.objectContaining({ amount: total(10000) }));
        expect(fees()).toHaveLength(3);
        expect(fees().every((f) => f.status === 'PENDING')).toBe(true);
        expect(db.tables.online_payments[0]).toMatchObject({ purpose: 'EXAM_FEES', amount: 10000 });
        expect(db.tables.online_payments[0].items).toHaveLength(3);
    });
    it('a church admin can only pay for active members of their own church', async () => {
        expect(
            (
                await request(as(admin1))
                    .post('/pay')
                    .send({ userIds: ['away'] })
            ).status,
        ).toBe(403);
        expect(
            (
                await request(as(admin1))
                    .post('/pay')
                    .send({ userIds: ['sus'] })
            ).status,
        ).toBe(400);
        expect(createCheckout).not.toHaveBeenCalled();
    });
    it('a member can pay only their own fee', async () => {
        const si = { id: 'si', role: 'RA', churchId: 'c1' };
        expect(
            (
                await request(as(si))
                    .post('/pay')
                    .send({ userIds: ['new'] })
            ).status,
        ).toBe(403);
        expect(
            (
                await request(as(si))
                    .post('/pay')
                    .send({ userIds: ['si'] })
            ).status,
        ).toBe(201);
    });
    it('nothing to pay for a member already on the last rank, or already paid', async () => {
        expect(
            (
                await request(as(admin1))
                    .post('/pay')
                    .send({ userIds: ['top'] })
            ).status,
        ).toBe(400);
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        expect(
            (
                await request(as(admin1))
                    .post('/pay')
                    .send({ userIds: ['new'] })
            ).status,
        ).toBe(400);
    });
    it('the confirmed payment marks every member paid, once', async () => {
        await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new', 'si'] });
        const pay = db.tables.online_payments[0];
        getCheckout.mockResolvedValue({
            checkout_id: 'chk_1',
            checkout_url: '',
            status: 'completed',
            reference: pay.id as string,
            amount: total(5000),
            currency: 'NGN',
        });
        const ev = (id: string) => ({
            id,
            type: 'collection.succeeded',
            created_at: new Date().toISOString(),
            organization_id: 'a',
            data: { checkout_id: 'chk_1', reference: pay.id, charge_id: 'ch_1' },
        });
        expect((await deliver(ev('evt_1'))).status).toBe(200);
        expect(fees().every((f) => f.status === 'PAID' && f.paymentId === pay.id && f.paidMethod === 'ONLINE')).toBe(
            true,
        );
        await deliver(ev('evt_1'));
        await deliver({ ...ev('evt_2'), type: 'checkout.completed' });
        expect(db.tables.online_payments[0].status).toBe('PAID');
    });
    it('money for a fee that was already paid another way is held for refund', async () => {
        await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new', 'si'] });
        const pay = db.tables.online_payments[0];
        // the association records one of them by hand before the online payment lands
        fees().find((f) => f.userId === 'new')!.status = 'PAID';
        getCheckout.mockResolvedValue({
            checkout_id: 'chk_1',
            checkout_url: '',
            status: 'completed',
            reference: pay.id as string,
            amount: total(5000),
            currency: 'NGN',
        });
        await deliver({
            id: 'evt_1',
            type: 'collection.succeeded',
            created_at: new Date().toISOString(),
            organization_id: 'a',
            data: { checkout_id: 'chk_1', reference: pay.id },
        });
        expect(fees().find((f) => f.userId === 'si')!.status).toBe('PAID');
        expect(db.tables.online_payments[0]).toMatchObject({ status: 'REVIEW' });
    });
});

describe('recording and rates', () => {
    it('only the association records payments made outside the app', async () => {
        expect(
            (
                await request(as(admin1))
                    .post('/record')
                    .send({ userIds: ['new'] })
            ).status,
        ).toBe(403);
        const ok = await request(as(officer))
            .post('/record')
            .send({ userIds: ['new', 'si'] });
        expect(ok.body.data).toMatchObject({ recorded: 2, total: 5000 });
        expect(fees().every((f) => f.status === 'PAID' && f.paidMethod === 'MANUAL')).toBe(true);
    });
    it('an unpaid fee follows a changed rate; only the system admin changes it', async () => {
        await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new'] });
        expect((await request(as(officer)).patch('/rates/f1').send({ amount: 2500 })).status).toBe(403);
        expect((await request(as(sysadmin)).patch('/rates/f1').send({ amount: 2500 })).status).toBe(200);
        await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new'] });
        expect(fees()[0].amount).toBe(2500);
    });
});

describe('the exam gate', () => {
    const exam = (extra = {}) => ({
        id: 'e1',
        title: 'Intern exam',
        status: 'PUBLISHED',
        rankId: 'r1',
        ranks: { level: 1 },
        questionCount: 1,
        duration: 30,
        examDate: null,
        ...extra,
    });
    const start = (who: Record<string, unknown>, examId = 'e1') =>
        request(as(who)).post(`/exams/${examId}/attempt`).send({});
    const newbie = { id: 'new', role: 'RA', churchId: 'c1', rankId: null };

    beforeEach(() => {
        db.tables.exams.push(exam());
        db.tables.questions.push({ id: 'q1', examId: 'e1', text: 'Q', options: ['a', 'b'], type: 'MCQ', points: 1 });
    });

    it('blocks an exam until the exam fee is paid', async () => {
        const res = await start(newbie);
        expect(res.status).toBe(402);
        expect(res.body.message).toMatch(/exam fee of .*2,000/);
        expect(db.tables.exam_attempts).toHaveLength(0);
    });
    it('lets the member in once paid, and uses the fee up: a resit needs a new one', async () => {
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        expect((await start(newbie)).status).toBe(201);
        expect(fees()[0].attemptId).toBe(db.tables.exam_attempts[0].id);
        // fails, a later exam for the same rank: no open voucher left
        db.tables.exam_attempts.length = 0;
        db.tables.exams.push(exam({ id: 'e2', title: 'Next year' }));
        db.tables.questions.push({ id: 'q2', examId: 'e2', text: 'Q', options: ['a', 'b'], type: 'MCQ', points: 1 });
        expect((await start(newbie, 'e2')).status).toBe(402);
    });
    it('resuming a started exam is never blocked', async () => {
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        await start(newbie);
        fees()[0].attemptId = 'x';
        db.tables.exam_fees.length = 0; // even with no voucher at all
        const res = await start(newbie);
        expect(res.status).toBe(200);
        expect(res.body.data.resumed).toBe(true);
    });
    it('unpaid annual dues of the church block its members even when their own fee is paid', async () => {
        const year = new Date().getFullYear();
        db.tables.dues_years.push({ id: 'y1', year, amount: 0 });
        db.tables.church_dues.push({ id: 'd1', duesYearId: 'y1', churchId: 'c1', amountDue: 50000, amountPaid: 0 });
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        const res = await start(newbie);
        expect(res.status).toBe(402);
        expect(res.body.message).toMatch(new RegExp(`${year} annual dues`));
        db.tables.church_dues[0].amountPaid = 50000; // the church pays
        expect((await start(newbie)).status).toBe(201);
    });
    it('a church the admin has not given an amount yet is not blocked', async () => {
        const year = new Date().getFullYear();
        db.tables.dues_years.push({ id: 'y1', year, amount: 0 });
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        expect((await start(newbie)).status).toBe(201);
    });
    it('another church with paid dues is not affected by this church owing', async () => {
        const year = new Date().getFullYear();
        db.tables.dues_years.push({ id: 'y1', year, amount: 0 });
        db.tables.church_dues.push(
            { id: 'd1', duesYearId: 'y1', churchId: 'c1', amountDue: 50000, amountPaid: 0 },
            { id: 'd2', duesYearId: 'y1', churchId: 'c2', amountDue: 50000, amountPaid: 50000 },
        );
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['away'] });
        expect((await start({ id: 'away', role: 'RA', churchId: 'c2', rankId: null })).status).toBe(201);
    });
    it('does nothing at all while the switch is off', async () => {
        flags.enforce = false;
        expect((await start(newbie)).status).toBe(201);
    });
    it('an exam with no rank is free', async () => {
        db.tables.exams.push(exam({ id: 'e3', rankId: null, ranks: null }));
        db.tables.questions.push({ id: 'q3', examId: 'e3', text: 'Q', options: ['a', 'b'], type: 'MCQ', points: 1 });
        expect((await start(newbie, 'e3')).status).toBe(201);
    });
    it('the published list says why an exam is blocked', async () => {
        const res = await request(as(newbie)).get('/published');
        expect(res.body.data.exams[0].access).toMatchObject({ ok: false, needs: 'EXAM_FEE', amount: 2000 });
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        const after = await request(as(newbie)).get('/published');
        expect(after.body.data.exams[0].access.ok).toBe(true);
    });
});

describe('telling people, receipts and statuses', () => {
    const settle = async (userIds: string[]) => {
        await request(as(admin1)).post('/pay').send({ userIds });
        const pay = db.tables.online_payments[0];
        getCheckout.mockResolvedValue({
            checkout_id: 'chk_1',
            checkout_url: '',
            status: 'completed',
            reference: pay.id as string,
            amount: (Number(pay.amount) + Number(pay.payerFee ?? 0)).toFixed(2),
            currency: 'NGN',
        });
        await deliver({
            id: 'evt_1',
            type: 'collection.succeeded',
            created_at: new Date().toISOString(),
            organization_id: 'a',
            data: { checkout_id: 'chk_1', reference: pay.id, charge_id: 'ch_9' },
        });
        return pay.id as string;
    };

    it('each member and the payer are notified when the payment lands', async () => {
        await settle(['new', 'si']);
        const to = (id: string) => db.tables.notifications.filter((n) => n.userId === id);
        expect(to('new')[0].message).toMatch(/exam fee of ₦2,000 has been paid/);
        expect(to('si')[0].message).toMatch(/₦3,000/);
        expect(to('ca1')[0].message).toMatch(/2 exam fees paid, ₦5,000/);
    });
    it('the payer, a paid-for member and the association can open the receipt; another church cannot', async () => {
        const id = await settle(['new', 'si']);
        const r = await request(as(admin1)).get(`/payments/${id}/receipt`);
        expect(r.status).toBe(200);
        expect(r.body.data).toMatchObject({ amount: 5000, church: 'Alpha', chargeId: 'ch_9', purpose: 'EXAM_FEES' });
        expect(r.body.data.receiptNo).toMatch(/^OGBA-[0-9A-F]{8}$/);
        expect(r.body.data.lines).toHaveLength(2);
        expect(
            (await request(as({ id: 'new', role: 'RA', churchId: 'c1' })).get(`/payments/${id}/receipt`)).status,
        ).toBe(200);
        expect((await request(as(officer)).get(`/payments/${id}/receipt`)).status).toBe(200);
        expect(
            (await request(as({ id: 'away', role: 'RA', churchId: 'c2' })).get(`/payments/${id}/receipt`)).status,
        ).toBe(403);
        expect(
            (await request(as({ id: 'cb', role: 'CHURCH_ADMIN', churchId: 'c2' })).get(`/payments/${id}/receipt`))
                .status,
        ).toBe(403);
    });
    it('an unpaid payment has no receipt, and history lists only paid ones', async () => {
        await request(as(admin1))
            .post('/pay')
            .send({ userIds: ['new'] });
        const pending = db.tables.online_payments[0].id as string;
        expect((await request(as(admin1)).get(`/payments/${pending}/receipt`)).status).toBe(404);
        expect((await request(as(admin1)).get('/payments/mine')).body.data.payments).toHaveLength(0);
    });
    it('the members list can show who has paid', async () => {
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        const res = await request(as(admin1)).get('/fee-status').query({ ids: 'new,si,away' });
        expect(res.body.data.statuses).toEqual({ new: 'PAID', si: 'UNPAID' }); // another church's member is left out
    });
    it('the exam list says the fee is paid', async () => {
        await request(as(officer))
            .post('/record')
            .send({ userIds: ['new'] });
        db.tables.exams.push({
            id: 'e1',
            title: 'Intern exam',
            status: 'PUBLISHED',
            rankId: 'r1',
            ranks: { level: 1 },
            questionCount: 1,
        });
        const res = await request(as({ id: 'new', role: 'RA', churchId: 'c1', rankId: null })).get('/published');
        expect(res.body.data.exams[0].access).toMatchObject({ ok: true, feePaid: true, amount: 2000 });
    });
});

describe('part payments and the association permission', () => {
    const newbie = { id: 'new', role: 'RA', churchId: 'c1', rankId: null };
    const exam = {
        id: 'e1',
        title: 'Intern exam',
        status: 'PUBLISHED',
        rankId: 'r1',
        ranks: { level: 1 },
        questionCount: 1,
        duration: 30,
        examDate: null,
    };
    const start = () => request(as(newbie)).post('/exams/e1/attempt').send({});
    let ev = 0;
    /** Bachs confirms the latest checkout for the amount it was made for. */
    const settleLatest = async () => {
        const pay = db.tables.online_payments[db.tables.online_payments.length - 1];
        const chk = `chk_${db.tables.online_payments.length}`;
        getCheckout.mockResolvedValue({
            checkout_id: chk,
            checkout_url: '',
            status: 'completed',
            reference: pay.id as string,
            amount: (Number(pay.amount) + Number(pay.payerFee ?? 0)).toFixed(2),
            currency: 'NGN',
        });
        return deliver({
            id: `evt_part_${++ev}`,
            type: 'collection.succeeded',
            created_at: new Date().toISOString(),
            organization_id: 'a',
            data: { checkout_id: chk, reference: pay.id, charge_id: `ch_${ev}` },
        });
    };
    const payExam = (body: object) => request(as(admin1)).post('/pay').send(body);

    beforeEach(() => {
        db.tables.exams.push(exam);
        db.tables.questions.push({ id: 'q1', examId: 'e1', text: 'Q', options: ['a', 'b'], type: 'MCQ', points: 1 });
    });

    it('a half payment charges half the fee and leaves the rest owing; a second one completes it', async () => {
        const res = await payExam({ userIds: ['new'], instalment: 'HALF' });
        expect(res.status).toBe(201);
        expect(res.body.data.amount).toBe(1000);
        expect(db.tables.online_payments[0]).toMatchObject({ instalment: 'HALF', amount: 1000 });
        await settleLatest();
        expect(fees()[0]).toMatchObject({ amountPaid: 1000, status: 'PENDING' });
        const list = await request(as(admin1)).get('/fees');
        expect(list.body.data.rows.find((r: { id: string }) => r.id === 'new')).toMatchObject({
            status: 'PART',
            amountPaid: 1000,
        });
        // the rest: the full balance is now 1000
        const rest = await payExam({ userIds: ['new'] });
        expect(rest.body.data.amount).toBe(1000);
        await settleLatest();
        expect(fees()[0]).toMatchObject({ amountPaid: 2000, status: 'PAID', paidMethod: 'ONLINE' });
    });
    it('the browser cannot choose the amount, only a share', async () => {
        const res = await payExam({ userIds: ['si'], instalment: 'QUARTER', amount: 1 });
        expect(res.body.data.amount).toBe(750); // a quarter of 3,000
        expect((await payExam({ userIds: ['si'], instalment: 'TENTH' })).status).toBeGreaterThanOrEqual(400);
    });
    it('a part-paid fee still blocks the exam, and says how much is left', async () => {
        await payExam({ userIds: ['new'], instalment: 'HALF' });
        await settleLatest();
        const res = await start();
        expect(res.status).toBe(402);
        expect(res.body.message).toMatch(/Part of the exam fee is paid/);
    });
    it('the association can allow a part-paid member in, and take it back', async () => {
        await payExam({ userIds: ['new'], instalment: 'HALF' });
        await settleLatest();
        expect((await request(as(officer)).patch('/fees/new/allow').send({ allow: true })).status).toBe(200);
        expect(fees()[0].allowedAt).toBeTruthy();
        await request(as(officer)).patch('/fees/new/allow').send({ allow: false });
        expect((await start()).status).toBe(402);
        await request(as(officer)).patch('/fees/new/allow').send({ allow: true });
        expect((await start()).status).toBe(201);
        expect(fees()[0].attemptId).toBe(db.tables.exam_attempts[0].id); // the voucher is used up
    });
    it('only the association can allow; nothing paid or fully paid needs none', async () => {
        await request(as(admin1)).get('/fees'); // creates the voucher
        expect((await request(as(officer)).patch('/fees/new/allow').send({ allow: true })).status).toBe(409);
        await payExam({ userIds: ['new'], instalment: 'HALF' });
        await settleLatest();
        expect((await request(as(admin1)).patch('/fees/new/allow').send({ allow: true })).status).toBe(403);
        await payExam({ userIds: ['new'] });
        await settleLatest();
        expect((await request(as(officer)).patch('/fees/new/allow').send({ allow: true })).status).toBe(409);
        expect((await start()).status).toBe(201); // fully paid: straight in
    });

    describe('annual dues', () => {
        const year = new Date().getFullYear();
        beforeEach(async () => {
            db.tables.dues_years.push({ id: 'y1', year, amount: 0 });
            db.tables.church_dues.push({
                id: 'd1',
                duesYearId: 'y1',
                churchId: 'c1',
                amountDue: 50000,
                amountPaid: 0,
                paymentStatus: 'PENDING',
            });
            db.tables.dues_payments = [];
            await request(as(officer))
                .post('/record')
                .send({ userIds: ['new'] }); // their own exam fee is settled
        });
        it('a quarter payment keeps the church blocked; reaching half of the dues opens exams', async () => {
            const res = await request(as(admin1)).post('/payments/dues/d1').send({ instalment: 'QUARTER' });
            expect(res.status).toBe(201);
            expect(res.body.data.amount).toBe(12500);
            await settleLatest();
            expect(db.tables.church_dues[0]).toMatchObject({ amountPaid: 12500, paymentStatus: 'PENDING' });
            const blocked = await start();
            expect(blocked.status).toBe(402);
            expect(blocked.body.message).toMatch(/At least half/);
            expect(blocked.body.message).toMatch(/25,000/);
            // another quarter brings it to exactly half: exams open, though the dues are not fully paid
            await request(as(admin1)).post('/payments/dues/d1').send({ instalment: 'QUARTER' });
            await settleLatest();
            expect(db.tables.church_dues[0]).toMatchObject({ amountPaid: 25000, paymentStatus: 'PENDING' });
            expect((await start()).status).toBe(201);
        });
        it('the association can allow the whole church in, and withdraw it', async () => {
            await request(as(admin1)).post('/payments/dues/d1').send({ instalment: 'QUARTER' });
            await settleLatest();
            expect((await request(as(admin1)).patch('/dues-rows/d1/allow-exams').send({ allow: true })).status).toBe(
                403,
            );
            expect((await request(as(officer)).patch('/dues-rows/d1/allow-exams').send({ allow: true })).status).toBe(
                200,
            );
            expect((await start()).status).toBe(201);
            db.tables.exam_attempts.length = 0;
            fees()[0].attemptId = null;
            await request(as(sysadmin)).patch('/dues-rows/d1/allow-exams').send({ allow: false });
            expect((await start()).status).toBe(402);
        });
        it('permission needs a part payment: nothing paid and fully paid are refused', async () => {
            expect((await request(as(officer)).patch('/dues-rows/d1/allow-exams').send({ allow: true })).status).toBe(
                409,
            );
            db.tables.church_dues[0].amountPaid = 50000;
            expect((await request(as(officer)).patch('/dues-rows/d1/allow-exams').send({ allow: true })).status).toBe(
                409,
            );
            expect((await start()).status).toBe(201); // fully paid: straight in
        });
    });
});

describe('deleting an attempt gives the exam fee back', () => {
    const releaseFee = async (id: string) => (await import('../src/services/examFee.service.js')).releaseFee(id);
    const seed = (rows: object[]) => {
        db = createFakeSupabase({ exam_fees: rows });
    };
    it('frees the voucher the deleted attempt used, so the member does not pay again', async () => {
        seed([{ id: 'f1', userId: 'u1', rankLevel: 3, status: 'PAID', attemptId: 'a1' }]);
        expect(await releaseFee('a1')).toBe('released');
        expect(db.tables.exam_fees[0].attemptId).toBeNull();
    });
    it('does nothing when the attempt used no voucher', async () => {
        seed([{ id: 'f1', userId: 'u1', rankLevel: 3, status: 'PAID', attemptId: 'a1' }]);
        expect(await releaseFee('other')).toBe('none');
        expect(db.tables.exam_fees[0].attemptId).toBe('a1');
    });
    it('leaves it alone when the member already has another unused voucher for that rank', async () => {
        seed([
            { id: 'f1', userId: 'u1', rankLevel: 3, status: 'PAID', attemptId: 'a1' },
            { id: 'f2', userId: 'u1', rankLevel: 3, status: 'PAID', attemptId: null },
        ]);
        expect(await releaseFee('a1')).toBe('already-open');
        expect(db.tables.exam_fees[0].attemptId).toBe('a1');
    });
});
