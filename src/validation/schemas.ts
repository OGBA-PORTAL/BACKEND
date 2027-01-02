import { FIELD_TYPES } from '../domain/programmeForm.js';
import { z } from 'zod';
import { HIKING_MAX, LTC_MAX } from '../domain/grading.js';

// ---------- primitives ----------
const id = z.string().trim().min(1, 'Required');
/** Forms send '' for "none"; normalise to null. */
const optionalId = z.preprocess((v) => (v === '' ? null : v), z.string().trim().min(1).nullish());
const name = z.string().trim().min(1, 'Required').max(60);
const password = z.string().min(8, 'Password must be at least 8 characters').max(128);
const optionalDate = z.preprocess((v) => (v === '' ? null : v), z.string().trim().min(1).nullish());

export const idParams = z.object({ id });
export const examIdParams = z.object({ examId: id });

// ---------- auth ----------
export const loginBody = z.object({
    raNumber: z.string().trim().min(1, 'RA Number is required'),
    password: z.string().min(1, 'Password is required'),
});

export const registerBody = z
    .object({
        firstName: name,
        lastName: name,
        password,
        churchId: optionalId,
        rankId: optionalId,
        role: z.enum(['RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN']).nullish(),
    })
    .refine((b) => !b.role || b.role === 'RA' || b.password.length >= 10, {
        message: 'Executive accounts need a password of at least 10 characters',
        path: ['password'],
    });

// ---------- users ----------
export const updateMeBody = z.object({ firstName: name.optional(), lastName: name.optional() });
export const changePasswordBody = z.object({ currentPassword: z.string().min(1), newPassword: password });
export const statusBody = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });
/** Church admins send `userIds` (their members); officers send a `churchId` (or `userIds`). */
export const bulkStatusBody = statusBody.extend({
    churchId: optionalId,
    userIds: z.array(id).min(1).max(1000).optional(),
});
export const roleBody = z.object({ role: z.enum(['RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN']) });
export const adminEditBody = z.object({ firstName: name.optional(), lastName: name.optional(), rankId: optionalId });
export const forcePasswordBody = z.object({ newPassword: password, mustChange: z.boolean().default(true) });

const memberRow = z.object({
    firstName: name,
    lastName: name,
    rank: z.string().trim().max(80).nullish(),
    /** Chosen by the church admin. Left out, the system makes a temporary one the member must change. */
    password: z.preprocess((v) => (v === '' ? undefined : v), password.optional()),
});
export const registerMembersBody = z.object({
    churchId: optionalId,
    dryRun: z.boolean().default(false),
    members: z.array(memberRow).min(1, 'Add at least one member').max(300, 'At most 300 members at a time'),
});

export const selfRegisterBody = z.object({ firstName: name, lastName: name, password, rankId: id.nullish() });

const isoDate = z.string().datetime({ offset: true }).nullish();
export const programmeTypes = [
    'RA_WEEK',
    'PARADE_COMPETITION',
    'ASVC',
    'CONFERENCE_IN_SESSION',
    'CONFERENCE_CAMP',
    'CONVENTION_IN_SESSION',
    'LEADERSHIP_TRAINING_CONFERENCE',
    'OTHER',
] as const;
const formField = z
    .object({
        id: z.string().regex(/^[a-z0-9_]{1,40}$/, 'Invalid field id'),
        label: z.string().trim().min(1).max(100),
        type: z.enum(FIELD_TYPES),
        required: z.boolean().default(false),
        help: z.string().trim().max(200).nullish(),
        options: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    })
    .refine((f) => f.type !== 'CHOICE' || (f.options?.length ?? 0) >= 2, {
        message: 'A choice question needs at least 2 options',
        path: ['options'],
    });
const formFields = z
    .array(formField)
    .max(20, 'At most 20 questions')
    .refine((fs) => new Set(fs.map((f) => f.id)).size === fs.length, { message: 'Question ids must be unique' });
const programmeFields = z.object({
    title: z.string().trim().min(2).max(120),
    type: z.enum(programmeTypes),
    kindLabel: z.string().trim().max(40).nullish(),
    description: z.string().trim().max(5000).nullish(),
    startsAt: isoDate,
    endsAt: isoDate,
    venue: z.string().trim().max(200).nullish(),
    registrationDeadline: isoDate,
    capacity: z.number().int().positive().max(100000).nullish(),
    fee: z.number().min(0).max(100_000_000).nullish(),
    isJoint: z.boolean(),
    entryMode: z.enum(['INDIVIDUAL', 'TEAM']),
    teamMin: z.number().int().min(1).max(200).nullish(),
    teamMax: z.number().int().min(1).max(200).nullish(),
    formFields,
    status: z.enum(['DRAFT', 'PUBLISHED', 'CLOSED', 'CANCELLED']),
});
const teamSizesOk = (d: { teamMin?: number | null; teamMax?: number | null }) =>
    !d.teamMin || !d.teamMax || d.teamMax >= d.teamMin;
const datesInOrder = (d: { startsAt?: string | null; endsAt?: string | null }) =>
    !d.startsAt || !d.endsAt || new Date(d.endsAt) >= new Date(d.startsAt);
export const createProgrammeBody = programmeFields
    .partial({ type: true, isJoint: true, status: true, formFields: true, entryMode: true })
    .refine(datesInOrder, { message: 'The end must not be before the start', path: ['endsAt'] })
    .refine(teamSizesOk, { message: 'The largest team cannot be smaller than the smallest', path: ['teamMax'] });
export const updateProgrammeBody = programmeFields
    .partial()
    .refine(datesInOrder, { message: 'The end must not be before the start', path: ['endsAt'] });
export const teamParams = z.object({ id, teamId: id });
const responsesShape = z.record(z.string(), z.union([z.string(), z.number(), z.boolean()]));
export const createTeamBody = z.object({
    memberIds: z.array(id).min(1).max(200),
    captainId: id.nullish(),
    responses: responsesShape.optional(),
});
export const updateTeamBody = z.object({
    memberIds: z.array(id).min(1).max(200).optional(),
    captainId: id.nullish(),
    responses: responsesShape.optional(),
});
export const programmeMemberParams = z.object({ id, userId: id });
/** Self: `responses`. Several members with the same answers: `userIds` + `responses`. Different answers each: `entries`. */
export const registerProgrammeBody = z.object({
    userIds: z.array(id).min(1).max(300).optional(),
    responses: responsesShape.optional(),
    entries: z
        .array(z.object({ userId: id, responses: responsesShape }))
        .min(1)
        .max(300)
        .optional(),
});
export const updateResponsesBody = z.object({ responses: responsesShape });
export const resolveReviewBody = z.object({ note: z.string().trim().min(3, 'Say what was done').max(300) });
export const receiptParams = z.object({ id });
export const paymentStatusQuery = z.object({ checkoutId: z.string().trim().min(3).max(100) });
export const recordPaymentBody = z.object({
    amount: z.number().positive().max(100_000_000),
    note: z.string().trim().max(200).nullish(),
});
export const checkInBody = z.object({ raNumber: z.string().trim().min(3).max(60) });
export const guestsBody = z.object({
    names: z.array(z.string().trim().min(1).max(80)).min(1).max(100),
    organisation: z.string().trim().min(1).max(80).optional(),
});
export const programmeRegistrationsQuery = z.object({ churchId: z.string().trim().min(1).optional() });

export const listUsersQuery = z.object({
    page: z.coerce.number().int().min(1).optional(),
    pageSize: z.coerce.number().int().min(1).max(500).optional(),
    search: z.string().trim().max(60).optional(),
    churchId: z.string().trim().min(1).optional(),
    role: z.enum(['RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN']).optional(),
    status: z.enum(['PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED']).optional(),
});

// ---------- churches ----------
export const createChurchBody = z.object({
    name: z.string().trim().min(2).max(100),
    code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{2,8}$/, 'Code must be 2-8 letters/digits'),
    phone: z.string().trim().max(30).nullish(),
});

// ---------- exams ----------
const examFields = {
    title: z.string().trim().min(2).max(150),
    duration: z.coerce.number().int().min(1).max(600),
    passMark: z.coerce.number().min(1).max(100),
    questionCount: z.coerce.number().int().min(1).max(500).optional(),
    description: z.string().trim().max(2000).nullish(),
    examDate: optionalDate,
};
// Association exams need a rank; an organisation's exams have none (the controller enforces which applies).
const examFee = z.coerce.number().min(0).max(100_000_000).nullable().optional();
export const createExamBody = z.object({
    ...examFields,
    rankId: id.optional(),
    organisationId: id.optional(),
    fee: examFee,
});
export const updateExamBody = z.object({ ...examFields, rankId: id.nullable(), fee: examFee }).partial();
export const examStatusBody = z.object({ status: z.enum(['DRAFT', 'PUBLISHED', 'COMPLETED', 'PAUSED']) });

const option = z.string().trim().min(1).max(500);
/** A question has three or four options: D may be left out, but then it cannot be the answer. */
const question = z
    .object({
        text: z.string().trim().min(1).max(2000),
        options: z.object({
            A: option,
            B: option,
            C: option,
            D: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), option.optional()),
        }),
        correctAnswer: z.enum(['A', 'B', 'C', 'D']),
        points: z.coerce.number().int().min(1).max(100).optional(),
    })
    .refine((q) => q.correctAnswer !== 'D' || !!q.options.D, {
        message: 'The answer is D but option D is empty',
        path: ['correctAnswer'],
    });
export const questionBody = question;
export type QuestionInput = z.infer<typeof question>;
export const batchQuestionsBody = z.object({ questions: z.array(question).min(1).max(500) });

// ---------- attempts ----------
const answers = z.record(z.string(), z.number().int().min(0).max(3));
export const saveProgressBody = z.object({ attemptId: id, answers });
export const submitAttemptBody = z.object({ attemptId: id, answers: answers.default({}) });
export const proctorEventBody = z.object({
    type: z.enum([
        'FACE_MISSING',
        'MULTIPLE_FACES',
        'LOOKING_AWAY',
        'TAB_SWITCH',
        'FULLSCREEN_EXIT',
        'CAMERA_OK',
        'CAMERA_DENIED',
        'CAMERA_UNAVAILABLE',
    ]),
    detail: z.string().trim().max(200).nullish(),
    /** Small JPEG (≈320px) as base64, no data: prefix. */
    snapshot: z
        .string()
        .max(90_000)
        .regex(/^[A-Za-z0-9+/=]+$/)
        .optional(),
    answers: answers.optional(),
});
export const attemptIdParams = z.object({ attemptId: id });
export const startAttemptBody = z.object({ examId: id });

// ---------- results ----------
const scoreOf = (max: number) => z.coerce.number().min(0).max(max);
export const assessmentBody = z.object({ ltcScore: scoreOf(LTC_MAX), hikingScore: scoreOf(HIKING_MAX) });
export const bulkAssessmentBody = z.object({
    updates: z.array(assessmentBody.extend({ id })).min(1).max(1000),
});
export const withholdBody = z.object({ isWithheld: z.boolean() });
export const releaseBody = z.object({ examId: id, release: z.boolean() });

// ---------- notifications ----------
export const createNotificationBody = z.object({
    userId: id,
    title: z.string().trim().min(1).max(150),
    message: z.string().trim().min(1).max(1000),
    type: z.enum(['INFO', 'ALERT', 'SUCCESS']).optional(),
});

// ---------- annual dues ----------
const churchAmount = z.object({ churchId: id, amount: z.number().min(0).max(100_000_000) });
export const createDuesYearBody = z.object({
    year: z.number().int().min(2000).max(2100),
    /** What each church owes this year. A church not listed has no amount yet and owes nothing until one is set. */
    amounts: z.array(churchAmount).max(2000).default([]),
    dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date')
        .nullish(),
    note: z.string().trim().max(300).nullish(),
});
export const setDuesAmountsBody = z.object({ amounts: z.array(churchAmount).min(1).max(2000) });
export const duesRowParams = z.object({ rowId: id });
export const adjustDuesBody = z.object({ amountDue: z.number().min(0).max(100_000_000) });
export const duesPaymentBody = z.object({
    amount: z.number().positive().max(100_000_000),
    note: z.string().trim().max(200).nullish(),
});

// ---------- exam fees ----------
export const examFeesQuery = z.object({
    page: z.coerce.number().int().min(1).optional(),
    pageSize: z.coerce.number().int().min(1).max(200).optional(),
    search: z.string().trim().max(60).optional(),
    churchId: z.string().trim().min(1).optional(),
});
const instalment = z.enum(['FULL', 'HALF', 'QUARTER']).default('FULL');
/** How the payer pays (decides the gateway charge they add): card or bank transfer. */
export const payMethod = z.enum(['CARD', 'TRANSFER']).optional();
/** Paying online: the browser sends a share and a method (never an amount); the server works out the money. */
export const startPaymentBody = z.object({ instalment, method: payMethod }).optional();
export const examFeeUsersBody = z.object({
    userIds: z.array(id).min(1, 'Choose at least one member').max(300),
    instalment,
    method: payMethod,
});
export const allowExamsBody = z.object({ allow: z.boolean() });
export const examFeeUserParams = z.object({ userId: id });
export const examFeeRateBody = z.object({ amount: z.number().min(0).max(10_000_000) });

// ---------- organisations ----------
const bankField = z.string().trim().max(60).nullish();
export const createOrganisationBody = z.object({
    name: z.string().trim().min(2).max(100),
    code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9]{2,10}$/, 'Code must be 2-10 letters/digits'),
    feePerHead: z.coerce.number().min(0).max(1_000_000).default(0),
});
export const updateOrganisationBody = z
    .object({
        name: z.string().trim().min(2).max(100),
        status: z.enum(['ACTIVE', 'SUSPENDED']),
        feePerHead: z.coerce.number().min(0).max(1_000_000),
        accountName: bankField,
        accountNumber: bankField,
        bankName: bankField,
        bankCode: bankField,
    })
    .partial();
export const orgAdminBody = z.object({
    firstName: z.string().trim().min(1).max(60),
    lastName: z.string().trim().min(1).max(60),
});
export const orgInviteTokenParams = z.object({ token: z.string().trim().min(10).max(100) });
export const orgParticipantParams = z.object({ id, userId: id });
export const participantRankBody = z.object({ rankId: id.nullable() });
export const payoutBody = z.object({
    amount: z.coerce.number().positive().max(1_000_000_000),
    reference: z.string().trim().min(2).max(100),
    note: z.string().trim().max(300).nullish(),
    /** One per form, so a double-click or a retry records the payout once. */
    idempotencyKey: z.string().trim().min(8).max(100).nullish(),
});

const reportDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const paymentReportQuery = z.object({
    from: reportDay.optional(),
    to: reportDay.optional(),
    stream: z.enum(['DUES', 'EXAM_FEES', 'PROGRAMME', 'TEAM', 'ORG_EXAM']).optional(),
    churchId: id.optional(),
    method: z.enum(['ONLINE', 'MANUAL']).optional(),
});
export const gatewayRuleBody = z.object({
    percent: z.number().min(0).max(100).nullable(),
    flat: z.number().min(0).max(1_000_000).nullable(),
    cap: z.number().min(0).max(10_000_000).nullable(),
});
export const withdrawalBody = z.object({
    withdrawnAt: z.string().datetime({ offset: true }),
    amount: z.number().positive().max(1_000_000_000),
    fee: z.number().min(0).max(1_000_000).default(0),
    reference: z.string().trim().max(100).nullish(),
    note: z.string().trim().max(300).nullish(),
});
export const gatewayFeeBody = z.object({ gatewayFee: z.number().min(0).max(10_000_000) });
