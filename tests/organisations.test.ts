import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase, FakeDb } from './helpers/fakeSupabase.js';
import { testUser } from './helpers/testUser.js';

let db: FakeDb;
vi.mock('../src/config/supabase.js', () => ({
    supabase: { from: (t: string) => db.from(t), rpc: (n: string, a: Record<string, unknown>) => db.rpc(n, a) },
}));
// `protect` normally reads a token; here the test names the caller in a header and the real role guards still run.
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

const examRoutes = (await import('../src/routes/exam.routes.js')).default;
const resultRoutes = (await import('../src/routes/result.routes.js')).default;
const programmeRoutes = (await import('../src/routes/programme.routes.js')).default;
const orgInviteRoutes = (await import('../src/routes/orgInvite.routes.js')).default;
const orgRoutes = (await import('../src/routes/organisation.routes.js')).default;
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const app = express();
app.use(express.json());
app.use('/exams', examRoutes);
app.use('/results', resultRoutes);
app.use('/organisations', orgRoutes);
app.use('/org-invites', orgInviteRoutes);
app.use('/programmes', programmeRoutes);
app.use(errorHandler);

const as = (user: Record<string, unknown>) => {
    const h = { 'x-user': JSON.stringify(user) };
    return {
        get: (u: string) => request(app).get(u).set(h),
        post: (u: string, b: object = {}) => request(app).post(u).set(h).send(b),
        patch: (u: string, b: object = {}) => request(app).patch(u).set(h).send(b),
        del: (u: string) => request(app).delete(u).set(h),
    };
};

const sysadmin = { id: 's1', role: 'SYSTEM_ADMIN' };
const officer = { id: 'o1', role: 'ASSOCIATION_OFFICER' };
const adminA = { id: 'aa', role: 'ORG_ADMIN' };
const adminB = { id: 'ab', role: 'ORG_ADMIN' };
const outsiderA = { id: 'xa', role: 'EXTERNAL' };
const outsiderB = { id: 'xb', role: 'EXTERNAL' };
const ra = { id: 'ra1', role: 'RA', churchId: 'c1' };
const churchAdmin = { id: 'ca1', role: 'CHURCH_ADMIN', churchId: 'c1' };

const q = (id: string, examId: string) => ({
    id,
    examId,
    text: 'Q',
    options: JSON.stringify(['a', 'b', 'c', 'd']),
    correctOption: 0,
    points: 1,
});

beforeEach(() => {
    db = createFakeSupabase({
        organisations: [
            { id: 'A', name: 'Conference', code: 'CONF', status: 'ACTIVE', feePerHead: 100 },
            { id: 'B', name: 'Other', code: 'OTH', status: 'ACTIVE', feePerHead: 0 },
        ],
        org_invites: [],
        org_counters: [],
        organisation_members: [
            { id: 'm1', organisationId: 'A', userId: 'aa', memberRole: 'ADMIN' },
            { id: 'm2', organisationId: 'B', userId: 'ab', memberRole: 'ADMIN' },
            { id: 'm3', organisationId: 'A', userId: 'xa', memberRole: 'PARTICIPANT' },
            { id: 'm4', organisationId: 'B', userId: 'xb', memberRole: 'PARTICIPANT' },
        ],
        users: [],
        ranks: [{ id: 'r1', name: 'Assistant Intern', level: 1 }],
        exams: [
            {
                id: 'eAssoc',
                title: 'Intern exam',
                status: 'PUBLISHED',
                rankId: 'r1',
                ranks: { level: 1 },
                organisationId: null,
                questionCount: 2,
                duration: 30,
            },
            {
                id: 'eA',
                title: 'Conf exam',
                status: 'PUBLISHED',
                rankId: null,
                ranks: null,
                organisationId: 'A',
                questionCount: 2,
                duration: 30,
                passMark: 50,
            },
            {
                id: 'eB',
                title: 'Other exam',
                status: 'PUBLISHED',
                rankId: null,
                ranks: null,
                organisationId: 'B',
                questionCount: 2,
                duration: 30,
                passMark: 50,
            },
        ],
        questions: [q('q1', 'eA'), q('q2', 'eA'), q('q3', 'eAssoc')],
        exam_attempts: [],
        audit_logs: [],
        notifications: [],
        exam_fees: [],
        dues_years: [],
        church_dues: [],
        exam_fee_rates: [],
        online_payments: [],
    });
});

describe('exam lists and ownership', () => {
    it('an organisation admin lists only their own organisation exams', async () => {
        const res = await as(adminA).get('/exams');
        expect(res.status).toBe(200);
        expect(res.body.data.exams.map((e: { id: string }) => e.id)).toEqual(['eA']);
    });
    it('association staff never see organisation exams, the system admin only by naming one', async () => {
        const ids = (r: { body: { data: { exams: { id: string }[] } } }) => r.body.data.exams.map((e) => e.id);
        expect(ids(await as(officer).get('/exams'))).toEqual(['eAssoc']);
        expect(ids(await as(sysadmin).get('/exams'))).toEqual(['eAssoc']);
        expect(ids(await as(sysadmin).get('/exams?organisationId=B'))).toEqual(['eB']);
    });
    it('another organisation, or the association, cannot open, change or publish an exam that is not theirs', async () => {
        expect((await as(adminB).get('/exams/eA')).status).toBe(404);
        expect((await as(adminB).patch('/exams/eA/status', { status: 'PAUSED' })).status).toBe(404);
        expect((await as(adminB).get('/exams/eA/questions')).status).toBe(404);
        expect((await as(officer).get('/exams/eA')).status).toBe(404);
        expect((await as(adminA).get('/exams/eAssoc')).status).toBe(404);
        expect((await as(adminA).patch('/exams/eAssoc/status', { status: 'PAUSED' })).status).toBe(404);
        expect((await as(adminA).get('/exams/eA')).status).toBe(200);
        expect((await as(sysadmin).get('/exams/eA')).status).toBe(200);
    });
    it('a member, church admin or outside candidate cannot reach the staff exam routes', async () => {
        for (const who of [ra, churchAdmin, outsiderA]) {
            expect((await as(who).get('/exams')).status).toBe(403);
            expect((await as(who).get('/exams/eA')).status).toBe(403);
        }
    });
});

describe('creating organisation exams', () => {
    it('an organisation admin creates an exam with no rank, owned by their organisation', async () => {
        const res = await as(adminA).post('/exams', { title: 'Leadership', duration: 30, passMark: 50, fee: 2500 });
        expect(res.status).toBe(201);
        expect(res.body.data.exam).toMatchObject({ organisationId: 'A', rankId: null, fee: 2500, status: 'DRAFT' });
    });
    it('an association exam still needs a rank, and an organisation admin cannot pose as the association', async () => {
        expect((await as(officer).post('/exams', { title: 'X', duration: 30, passMark: 50 })).status).toBe(400);
        const res = await as(adminA).post('/exams', {
            title: 'X',
            duration: 30,
            passMark: 50,
            rankId: 'r1',
            organisationId: 'B',
        });
        expect(res.status).toBe(400); // cannot name another organisation
    });
    it('the system admin can create an exam for a named organisation', async () => {
        const res = await as(sysadmin).post('/exams', {
            title: 'For B',
            duration: 30,
            passMark: 50,
            organisationId: 'B',
        });
        expect(res.body.data.exam).toMatchObject({ organisationId: 'B', rankId: null });
    });
});

describe('who sees and sits what', () => {
    it('an outside candidate sees only their organisation exams; a member sees association ones', async () => {
        const titles = (r: { body: { data: { exams: { title: string }[] } } }) => r.body.data.exams.map((e) => e.title);
        expect(titles(await as(outsiderA).get('/exams/published'))).toEqual(['Conf exam']);
        expect(titles(await as(outsiderB).get('/exams/published'))).toEqual(['Other exam']);
        expect(titles(await as(ra).get('/exams/published'))).toEqual(['Intern exam']);
    });
    it('an RA who joined an organisation sees its exams too, with no rank rule applied', async () => {
        db.tables.organisation_members.push({
            id: 'm9',
            organisationId: 'A',
            userId: 'ra1',
            memberRole: 'PARTICIPANT',
        });
        const res = await as({ ...ra, rankId: 'r1', ranks: { name: 'Intern', level: 5 } }).get('/exams/published');
        const conf = res.body.data.exams.find((e: { id: string }) => e.id === 'eA');
        expect(conf).toMatchObject({ access: { ok: true }, eligibility: { eligible: true } });
    });
    it("an outsider cannot start an association exam or another organisation's exam", async () => {
        expect((await as(outsiderA).post('/exams/eAssoc/attempt')).status).toBe(404);
        expect((await as(outsiderA).post('/exams/eB/attempt')).status).toBe(404);
        expect(db.tables.exam_attempts).toHaveLength(0);
    });
    it('a suspended organisation gives its people no access', async () => {
        db.tables.organisations[0].status = 'SUSPENDED';
        expect((await as(outsiderA).post('/exams/eA/attempt')).status).toBe(404);
        expect((await as(adminA).get('/exams/eA')).status).toBe(404);
    });
});

describe('sitting an organisation exam', () => {
    it('is graded on the exam alone and the result is final at once', async () => {
        const start = await as(outsiderA).post('/exams/eA/attempt');
        expect(start.status).toBe(201);
        const attemptId = start.body.data.attemptId;
        const res = await as(outsiderA).post('/exams/submit', { attemptId, answers: { q1: 0, q2: 1 } });
        expect(res.status).toBe(200);
        expect(db.tables.exam_attempts[0]).toMatchObject({
            status: 'SUBMITTED',
            examScore: 50,
            score: 50,
            passed: true,
        });
        expect(db.tables.exam_attempts[0].assessedAt).toBeTruthy();
    });
});

describe('results stay inside their organisation', () => {
    const attempt = (id: string, examId: string, org: string | null, userId: string, extra = {}) => ({
        id,
        examId,
        userId,
        status: 'SUBMITTED',
        isWithheld: false,
        score: 70,
        passed: true,
        assessedAt: '2026-12-01T00:00:00Z',
        users: { firstName: 'P', lastName: userId, raNumber: userId, churchId: userId === 'ra1' ? 'c1' : null },
        exams: { title: examId, passMark: 50, organisationId: org, resultsReleased: true },
        ...extra,
    });
    beforeEach(() => {
        db.tables.exam_attempts.push(
            attempt('t1', 'eAssoc', null, 'ra1'),
            attempt('t2', 'eA', 'A', 'xa'),
            attempt('t3', 'eB', 'B', 'xb'),
            attempt('t4', 'eA', 'A', 'ra1'), // an RA who also sat the conference exam
        );
    });
    const ids = (r: { body: { data: { results: { id: string }[] } } }) => r.body.data.results.map((x) => x.id).sort();
    it('each organisation admin sees only their own results, the association only its own', async () => {
        expect(ids(await as(adminA).get('/results'))).toEqual(['t2', 't4']);
        expect(ids(await as(adminB).get('/results'))).toEqual(['t3']);
        expect(ids(await as(officer).get('/results'))).toEqual(['t1']);
    });
    it('a church admin never sees an organisation exam result, even of their own member', async () => {
        const res = await as(churchAdmin).get('/results/church');
        expect(ids(res)).toEqual(['t1']);
        expect((await as(churchAdmin).get('/results/t4')).status).toBe(404);
    });
    it("one organisation cannot open, withhold or assess another's attempt", async () => {
        expect((await as(adminB).get('/results/t2')).status).toBe(404);
        expect((await as(adminB).patch('/results/t2/withhold', { isWithheld: true })).status).toBe(404);
        expect((await as(officer).get('/results/t2')).status).toBe(404);
        expect((await as(adminA).get('/results/t1')).status).toBe(404);
        expect((await as(adminA).get('/results/t2')).status).toBe(200);
    });
    it('an outside candidate can read only their own result', async () => {
        expect((await as(outsiderA).get('/results/t2')).status).toBe(200);
        expect((await as(outsiderA).get('/results/t3')).status).toBe(403); // another organisation's: refused
        expect((await as(outsiderA).get('/results/t4')).status).toBe(403); // someone else\'s, in their own organisation
    });
    it('organisation admins cannot run association assessments', async () => {
        expect((await as(adminA).patch('/results/t2/assessment', { ltcScore: 5, hikingScore: 5 })).status).toBe(403);
        expect((await as(adminA).patch('/results/bulk-assessment', { updates: [] })).status).toBe(403);
    });
});

describe('managing organisations', () => {
    it('only the system admin creates or changes organisations; officers can look', async () => {
        const body = { name: 'Youth Body', code: 'YB', feePerHead: 150 };
        expect((await as(officer).post('/organisations', body)).status).toBe(403);
        expect((await as(adminA).post('/organisations', body)).status).toBe(403);
        const res = await as(sysadmin).post('/organisations', body);
        expect(res.status).toBe(201);
        expect(res.body.data.organisation).toMatchObject({ code: 'YB', feePerHead: 150 });
        expect((await as(officer).get('/organisations')).status).toBe(200);
        expect((await as(officer).patch('/organisations/A', { feePerHead: 1 })).status).toBe(403);
        expect((await as(adminA).get('/organisations')).status).toBe(403);
    });
    it('a code can be used only once', async () => {
        const res = await as(sysadmin).post('/organisations', { name: 'Copy', code: 'conf', feePerHead: 0 });
        expect(res.status).toBe(409);
    });
    it('creating an admin issues a login number once and links them to the organisation', async () => {
        const res = await as(sysadmin).post('/organisations/A/admins', { firstName: 'Ada', lastName: 'Obi' });
        expect(res.status).toBe(201);
        expect(res.body.data.raNumber).toMatch(/^EXT\/CONF\/\d{4}\/0001$/);
        expect(res.body.data.tempPassword).toHaveLength(10);
        const user = db.tables.users[0];
        expect(user).toMatchObject({ role: 'ORG_ADMIN', churchId: null, mustChangePassword: true });
        expect(user.password).not.toContain(res.body.data.tempPassword);
        expect(
            db.tables.organisation_members.some(
                (m) => m.userId === user.id && m.organisationId === 'A' && m.memberRole === 'ADMIN',
            ),
        ).toBe(true);
        const second = await as(sysadmin).post('/organisations/A/admins', { firstName: 'Bola', lastName: 'Eze' });
        expect(second.body.data.raNumber).toMatch(/\/0002$/);
        expect(db.tables.audit_logs.some((l) => l.action === 'ORG_ADMIN_CREATE')).toBe(true);
    });
    it('an unknown organisation gives 404', async () => {
        expect((await as(sysadmin).post('/organisations/nope/admins', { firstName: 'A', lastName: 'B' })).status).toBe(
            404,
        );
    });
});

describe('association-only features stay closed to outside accounts', () => {
    it('outside candidates and organisation admins cannot reach programmes', async () => {
        expect((await as(outsiderA).get('/programmes')).status).toBe(403);
        expect((await as(adminA).get('/programmes')).status).toBe(403);
    });
});

describe('invite links and candidate sign-up', () => {
    const anon = () => ({
        get: (u: string) =>
            request(app)
                .get(u)
                .set({ 'x-user': JSON.stringify({ id: 'none', role: 'RA' }) }),
        post: (u: string, b: object) =>
            request(app)
                .post(u)
                .set({ 'x-user': JSON.stringify({ id: 'none', role: 'RA' }) })
                .send(b),
    });
    const newLink = async (who = adminA, org = 'A') =>
        (await as(who).post(`/organisations/${org}/invite`)).body.data.token as string;

    it('an organisation admin creates, reads and revokes their own link; rotating kills the old one', async () => {
        const t1 = await newLink();
        expect((await as(adminA).get('/organisations/A/invite')).body.data.token).toBe(t1);
        const t2 = await newLink();
        expect(t2).not.toBe(t1);
        expect((await anon().get(`/org-invites/${t1}`)).status).toBe(404);
        expect((await anon().get(`/org-invites/${t2}`)).body.data.organisationName).toBe('Conference');
        expect((await as(adminA).del('/organisations/A/invite')).status).toBe(204);
        expect((await anon().get(`/org-invites/${t2}`)).status).toBe(404);
    });
    it("nobody else can manage another organisation's link or candidates", async () => {
        expect((await as(adminB).post('/organisations/A/invite')).status).toBe(404);
        expect((await as(adminB).get('/organisations/A/participants')).status).toBe(404);
        expect((await as(officer).post('/organisations/A/invite')).status).toBe(403);
        expect((await as(ra).post('/organisations/A/invite')).status).toBe(403);
        expect((await as(outsiderA).get('/organisations/A/participants')).status).toBe(403);
        expect((await as(sysadmin).post('/organisations/A/invite')).status).toBe(201);
    });
    it('an outsider signs up from the link: active account, login number, member of that organisation only', async () => {
        const token = await newLink();
        const res = await anon().post(`/org-invites/${token}/register`, {
            firstName: 'Tola',
            lastName: 'Ade',
            password: 'secret1234',
        });
        expect(res.status).toBe(201);
        expect(res.body.data.raNumber).toMatch(/^EXT\/CONF\/\d{4}\/0001$/);
        const user = db.tables.users.find((u) => u.raNumber === res.body.data.raNumber)!;
        expect(user).toMatchObject({ role: 'EXTERNAL', status: 'ACTIVE', churchId: null, rankId: null });
        expect(user.password).not.toBe('secret123');
        expect(
            db.tables.organisation_members.some(
                (m) => m.userId === user.id && m.organisationId === 'A' && m.memberRole === 'PARTICIPANT',
            ),
        ).toBe(true);
        expect(db.tables.organisation_members.some((m) => m.userId === user.id && m.organisationId === 'B')).toBe(
            false,
        );
    });
    it("a revoked, unknown or suspended organisation's link does not work", async () => {
        const token = await newLink();
        db.tables.organisations[0].status = 'SUSPENDED';
        expect(
            (
                await anon().post(`/org-invites/${token}/register`, {
                    firstName: 'A',
                    lastName: 'B',
                    password: 'secret1234',
                })
            ).status,
        ).toBe(404);
        expect(
            (
                await anon().post('/org-invites/not-a-real-token-xx/register', {
                    firstName: 'A',
                    lastName: 'B',
                    password: 'secret1234',
                })
            ).status,
        ).toBe(404);
        expect(db.tables.users).toHaveLength(0);
    });
    it("an RA joins from the link while signed in, and can then see that organisation's exams; repeating is harmless", async () => {
        const token = await newLink();
        expect((await as(ra).post(`/org-invites/${token}/join`)).status).toBe(200);
        expect((await as(ra).post(`/org-invites/${token}/join`)).status).toBe(200);
        expect(db.tables.organisation_members.filter((m) => m.userId === 'ra1')).toHaveLength(1);
        const titles = (await as(ra).get('/exams/published')).body.data.exams
            .map((e: { title: string }) => e.title)
            .sort();
        expect(titles).toEqual(['Conf exam', 'Intern exam']);
        expect((await as(adminB).post(`/org-invites/${token}/join`)).status).toBe(403); // admins cannot be candidates
    });
    it("an organisation admin lists their candidates, resets an outsider's password, and removes someone", async () => {
        const list = await as(adminA).get('/organisations/A/participants');
        expect(list.status).toBe(200);
        db.tables.users.push(
            {
                id: 'xa',
                firstName: 'Out',
                lastName: 'Sider',
                raNumber: 'EXT/CONF/2026/0009',
                role: 'EXTERNAL',
                status: 'ACTIVE',
                password: 'old',
            },
            {
                id: 'aa',
                firstName: 'Ad',
                lastName: 'Min',
                raNumber: 'EXT/CONF/2026/0001',
                role: 'ORG_ADMIN',
                status: 'ACTIVE',
                password: 'old',
            },
        );
        const rows = (await as(adminA).get('/organisations/A/participants')).body.data.participants;
        expect(rows.map((r: { userId: string }) => r.userId).sort()).toEqual(['aa', 'xa']);
        const reset = await as(adminA).post('/organisations/A/participants/xa/reset-password');
        expect(reset.status).toBe(200);
        expect(reset.body.data.tempPassword).toHaveLength(10);
        expect(db.tables.users.find((u) => u.id === 'xa')).toMatchObject({ mustChangePassword: true });
        expect((await as(adminA).post('/organisations/A/participants/aa/reset-password')).status).toBe(403);
        expect((await as(adminA).post('/organisations/A/participants/xb/reset-password')).status).toBe(404); // belongs to B
        expect((await as(adminA).del('/organisations/A/participants/aa')).status).toBe(403);
        const gone = await as(adminA).del('/organisations/A/participants/xa');
        expect(gone.status).toBe(200);
        expect(gone.body.data.outcome).toBe('ERASED'); // the account itself is wiped
        expect(db.tables.users.find((u) => u.id === 'xa')).toBeUndefined();
        expect((await as(outsiderA).post('/exams/eA/attempt')).status).toBe(404); // lost access
    });
    it('the admin sees which organisations they run', async () => {
        const res = await as(adminA).get('/organisations/mine');
        expect(res.body.data.organisations).toHaveLength(1);
        expect(res.body.data.organisations[0]).toMatchObject({ id: 'A', name: 'Conference', code: 'CONF' });
    });
});
