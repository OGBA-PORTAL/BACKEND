-- 0010: team entries (e.g. Parade Competition). A church admin enters a TEAM: name, members, captain, team-level answers.
-- Every team member still gets their own registration row (so they have a pass and can be checked in); the fee and the
-- capacity apply to the team.

ALTER TABLE public.programmes
    ADD COLUMN IF NOT EXISTS "entryMode" text NOT NULL DEFAULT 'INDIVIDUAL' CHECK ("entryMode" IN ('INDIVIDUAL','TEAM')),
    ADD COLUMN IF NOT EXISTS "teamMin" integer CHECK ("teamMin" IS NULL OR "teamMin" >= 1),
    ADD COLUMN IF NOT EXISTS "teamMax" integer CHECK ("teamMax" IS NULL OR "teamMax" >= 1);

CREATE TABLE IF NOT EXISTS public.programme_teams (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "programmeId"       uuid NOT NULL REFERENCES public.programmes(id) ON DELETE CASCADE,
    "churchId"          uuid NOT NULL REFERENCES public.churches(id) ON DELETE CASCADE,
    name                text NOT NULL,
    "captainId"         uuid REFERENCES public.users(id) ON DELETE SET NULL,
    responses           jsonb NOT NULL DEFAULT '{}'::jsonb,
    "registeredBy"      uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "paymentStatus"     text NOT NULL DEFAULT 'NOT_REQUIRED' CHECK ("paymentStatus" IN ('NOT_REQUIRED','PENDING','PAID')),
    "amountPaid"        numeric(12,2) NOT NULL DEFAULT 0,
    "paidAt"            timestamptz,
    "paymentNote"       text,
    "paymentRecordedBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS programme_teams_name_idx ON public.programme_teams ("programmeId", lower(name));
ALTER TABLE public.programme_teams ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.programme_registrations
    ADD COLUMN IF NOT EXISTS "teamId" uuid REFERENCES public.programme_teams(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS programme_registrations_team_idx ON public.programme_registrations ("teamId");
