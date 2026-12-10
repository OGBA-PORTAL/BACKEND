-- 0000: baseline schema of the OGBA portal (core tables), reconstructed from the LIVE Supabase database on 2026-12-10.
--
-- Fresh database:  run this file, then every later file in this folder, in order.
-- Existing database: this file is idempotent (IF NOT EXISTS) and changes nothing that already exists.
--
-- Payments tables (fee_items, payments, payment_items, registrations) live on the payments branch and move into
-- this folder when that branch is merged. Constraints marked [assumed] are what the application relies on; confirm
-- them against the live database with db/introspect.sql.

-- ---------- enums ----------
DO $$ BEGIN CREATE TYPE public."Role" AS ENUM ('RA', 'CHURCH_ADMIN', 'ASSOCIATION_OFFICER', 'SYSTEM_ADMIN'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE public."AccountStatus" AS ENUM ('PENDING_ACTIVATION', 'ACTIVE', 'SUSPENDED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE public."ExamStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'COMPLETED', 'PAUSED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE public."AttemptStatus" AS ENUM ('STARTED', 'SUBMITTED', 'GRADED'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE public."QuestionType" AS ENUM ('MCQ', 'THEORY'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------- churches & ranks ----------
CREATE TABLE IF NOT EXISTS public.churches (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code        text NOT NULL UNIQUE,                       -- [confirmed unique 2026-12-10] appears in every RA number
    name        text NOT NULL,
    phone       text,
    address     text NOT NULL DEFAULT 'Ogbomoso',
    city        text NOT NULL DEFAULT 'Ogbomoso',
    state       text NOT NULL DEFAULT 'Oyo',
    "createdAt" timestamptz NOT NULL DEFAULT now(),
    "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ranks (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name        text NOT NULL,
    level       integer NOT NULL UNIQUE,                    -- [confirmed unique 2026-12-10] 1 = lowest rank
    "createdAt" timestamptz NOT NULL DEFAULT now(),
    "updatedAt" timestamptz NOT NULL DEFAULT now()
);

-- ---------- users ----------
CREATE TABLE IF NOT EXISTS public.users (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "raNumber"          text NOT NULL UNIQUE,               -- [confirmed unique 2026-12-10] RA/OGBA/<church>/<year>/<seq>
    password            text NOT NULL,                      -- bcrypt hash
    "firstName"         text NOT NULL,
    "lastName"          text NOT NULL,
    role                public."Role" NOT NULL DEFAULT 'RA',
    status              public."AccountStatus" NOT NULL DEFAULT 'PENDING_ACTIVATION',
    "churchId"          uuid REFERENCES public.churches(id),
    "rankId"            uuid REFERENCES public.ranks(id),
    "passwordChangedAt" timestamptz,                        -- JWTs issued before this are rejected
    status_updated_by   uuid REFERENCES public.users(id),
    "createdAt"         timestamptz NOT NULL DEFAULT now(),
    "updatedAt"         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_church_idx ON public.users ("churchId");

-- ---------- exams ----------
CREATE TABLE IF NOT EXISTS public.exams (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title             text NOT NULL,
    description       text,
    "rankId"          uuid REFERENCES public.ranks(id),
    duration          integer NOT NULL DEFAULT 60,          -- minutes
    "passMark"        integer NOT NULL DEFAULT 50,
    status            public."ExamStatus" NOT NULL DEFAULT 'DRAFT',
    "examDate"        timestamptz,
    "questionCount"   integer DEFAULT 50,
    "resultsReleased" boolean DEFAULT false,
    "createdBy"       uuid REFERENCES public.users(id),
    "createdAt"       timestamptz NOT NULL DEFAULT now(),
    "updatedAt"       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.questions (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "examId"        uuid REFERENCES public.exams(id) ON DELETE CASCADE,
    text            text NOT NULL,
    type            public."QuestionType" NOT NULL DEFAULT 'MCQ',
    options         jsonb NOT NULL,
    "correctOption" integer,
    points          integer NOT NULL DEFAULT 1,
    "createdAt"     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.exam_attempts (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId"      uuid REFERENCES public.users(id),
    "examId"      uuid REFERENCES public.exams(id),
    status        public."AttemptStatus" NOT NULL DEFAULT 'STARTED',
    questions     jsonb,                                    -- ids of the questions drawn for this attempt
    answers       jsonb,                                    -- { questionId: optionIndex }
    "startedAt"   timestamptz NOT NULL DEFAULT now(),
    "submittedAt" timestamptz,
    "totalPoints" integer DEFAULT 0,
    "examScore"   double precision DEFAULT 0,               -- exam percentage 0-100
    "ltcScore"    double precision DEFAULT 0,               -- 0-10
    "hikingScore" double precision DEFAULT 0,               -- 0-10
    score         integer DEFAULT 0,                        -- final: exam*0.8 + ltc + hiking
    passed        boolean DEFAULT false,                    -- only meaningful when "assessedAt" is set (see 0001)
    "isWithheld"  boolean DEFAULT false,
    "createdAt"   timestamptz NOT NULL DEFAULT now(),
    "updatedAt"   timestamptz NOT NULL DEFAULT now(),
    UNIQUE ("userId", "examId")                             -- [NOT on live DB as of 2026-12-10 — added by 0006] one attempt per member per exam
);
CREATE INDEX IF NOT EXISTS exam_attempts_exam_idx ON public.exam_attempts ("examId");

-- ---------- notifications & audit ----------
CREATE TABLE IF NOT EXISTS public.notifications (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId"    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title       varchar NOT NULL,
    message     text NOT NULL,
    type        varchar DEFAULT 'INFO',
    read        boolean DEFAULT false,
    "createdAt" timestamptz DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId"     uuid REFERENCES public.users(id),
    action       text NOT NULL,
    resource     text NOT NULL,
    "resourceId" uuid,
    details      jsonb,
    "ipAddress"  text,
    "userAgent"  text,
    "createdAt"  timestamptz NOT NULL DEFAULT now()
);
