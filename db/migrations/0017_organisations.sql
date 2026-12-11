-- 0017: organisations. Outside bodies (e.g. the Conference) run their own exams on the platform.
--  organisations         : one row per outside body. The association itself is NOT a row: exams.organisationId IS NULL
--                          means an association exam, so everything that exists today is unchanged.
--  organisation_members  : who belongs to which organisation (ADMIN runs its exams, PARTICIPANT sits them).
--  org_invites           : a link candidates use to sign up / join (one live link per organisation).
--  org_counters          : race-free login numbers EXT/<CODE>/<year>/<NNNN> for outsiders and org admins.
--  users.role            : ORG_ADMIN (runs an organisation's exams) and EXTERNAL (outside candidate) are new roles.
--  exams                 : organisationId (owner) and fee (price per candidate, null/0 = free; used from the money phase).

ALTER TYPE public."Role" ADD VALUE IF NOT EXISTS 'ORG_ADMIN';
ALTER TYPE public."Role" ADD VALUE IF NOT EXISTS 'EXTERNAL';

CREATE TABLE IF NOT EXISTS public.organisations (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name           text NOT NULL,
    code           text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{2,10}$'),
    status         text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','SUSPENDED')),
    "feePerHead"   numeric(12,2) NOT NULL DEFAULT 0 CHECK ("feePerHead" >= 0),
    "accountName"  text,
    "accountNumber" text,
    "bankName"     text,
    "bankCode"     text,
    "createdBy"    uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.organisation_members (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "organisationId" uuid NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
    "userId"         uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "memberRole"     text NOT NULL DEFAULT 'PARTICIPANT' CHECK ("memberRole" IN ('ADMIN','PARTICIPANT')),
    "createdAt"      timestamptz NOT NULL DEFAULT now(),
    UNIQUE ("organisationId", "userId")
);
CREATE INDEX IF NOT EXISTS organisation_members_user_idx ON public.organisation_members ("userId");

CREATE TABLE IF NOT EXISTS public.org_invites (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "organisationId" uuid NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
    token            text NOT NULL UNIQUE,
    "createdBy"      uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"      timestamptz NOT NULL DEFAULT now(),
    "revokedAt"      timestamptz
);
CREATE INDEX IF NOT EXISTS org_invites_org_idx ON public.org_invites ("organisationId") WHERE "revokedAt" IS NULL;

CREATE TABLE IF NOT EXISTS public.org_counters (
    "organisationId" uuid    NOT NULL REFERENCES public.organisations(id) ON DELETE CASCADE,
    year             integer NOT NULL,
    last             integer NOT NULL DEFAULT 0,
    PRIMARY KEY ("organisationId", year)
);

-- Atomically hands out EXT/<CODE>/<year>/<NNNN>; the UPDATE locks the counter row so two sign-ups never collide.
CREATE OR REPLACE FUNCTION public.next_org_number(p_org uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_code text;
    v_year integer := EXTRACT(YEAR FROM now())::integer;
    v_next integer;
BEGIN
    SELECT code INTO v_code FROM public.organisations WHERE id = p_org;
    IF v_code IS NULL THEN
        RAISE EXCEPTION 'Unknown organisation %', p_org USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.org_counters ("organisationId", year, last) VALUES (p_org, v_year, 0)
        ON CONFLICT ("organisationId", year) DO NOTHING;
    UPDATE public.org_counters SET last = last + 1
        WHERE "organisationId" = p_org AND year = v_year
        RETURNING last INTO v_next;
    RETURN 'EXT/' || v_code || '/' || v_year || '/' || lpad(v_next::text, 4, '0');
END;
$$;
REVOKE ALL ON FUNCTION public.next_org_number(uuid) FROM PUBLIC, anon, authenticated;

ALTER TABLE public.exams
    ADD COLUMN IF NOT EXISTS "organisationId" uuid REFERENCES public.organisations(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS fee numeric(12,2) CHECK (fee IS NULL OR fee >= 0);
CREATE INDEX IF NOT EXISTS exams_organisation_idx ON public.exams ("organisationId");

ALTER TABLE public.organisations        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organisation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_invites          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_counters         ENABLE ROW LEVEL SECURITY;
