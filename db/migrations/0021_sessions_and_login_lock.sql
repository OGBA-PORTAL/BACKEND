-- 0021: server-side sessions and login lockout.
--   sessions: one row per signed-in browser. The cookie holds a random id; only its SHA-256 hash is stored, so a leaked
--   database cannot be replayed. Logging out, changing the password or being suspended ends a session on the server.
--   users.failedLoginCount / lastFailedAt / lockedUntil: wrong passwords lock the account for a while (15 min, then 1 h,
--   then 6 h). record_login_failure() adds one failure atomically, so parallel guesses cannot dodge the counter.

CREATE TABLE IF NOT EXISTS public.sessions (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId"      uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "tokenHash"   text NOT NULL UNIQUE,
    "createdAt"   timestamptz NOT NULL DEFAULT now(),
    "lastUsedAt"  timestamptz NOT NULL DEFAULT now(),
    "expiresAt"   timestamptz NOT NULL,
    "revokedAt"   timestamptz,
    ip            text,
    "userAgent"   text
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON public.sessions ("userId");
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;   -- backend (service role) only; no policies for browsers

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS "failedLoginCount" integer NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS "lastFailedAt" timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS "lockedUntil" timestamptz;

CREATE OR REPLACE FUNCTION public.record_login_failure(p_user uuid) RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_count integer;
BEGIN
    UPDATE public.users u
       SET "failedLoginCount" = CASE
               WHEN u."lastFailedAt" IS NULL OR u."lastFailedAt" < now() - interval '24 hours' THEN 1
               ELSE u."failedLoginCount" + 1 END,
           "lastFailedAt" = now()
     WHERE u.id = p_user
    RETURNING u."failedLoginCount" INTO v_count;
    RETURN COALESCE(v_count, 0);
END;
$$;
REVOKE ALL ON FUNCTION public.record_login_failure(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_login_failure(uuid) TO service_role;
