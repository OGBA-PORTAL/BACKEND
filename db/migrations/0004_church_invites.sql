-- 0004: per-church invite links for adult self-registration (P7). One active link per church; rotating revokes the old one.
CREATE TABLE IF NOT EXISTS public.church_invites (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "churchId"  uuid NOT NULL REFERENCES public.churches(id) ON DELETE CASCADE,
    token       text NOT NULL UNIQUE,
    "createdBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt" timestamptz NOT NULL DEFAULT now(),
    "revokedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS church_invites_church_idx ON public.church_invites ("churchId") WHERE "revokedAt" IS NULL;
ALTER TABLE public.church_invites ENABLE ROW LEVEL SECURITY;
