-- 0003: race-free RA numbers + forced password change at first login (P7 registration).
--
-- next_ra_number(church) hands out RA/OGBA/<churchCode>/<year>/<NNNN> atomically: the counter row is locked
-- by the UPDATE, so two executives registering at the same moment can never receive the same number.
-- The counter is seeded from the highest existing number so it is safe on a populated database. Idempotent.

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS "mustChangePassword" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS public.ra_counters (
    "churchId" uuid    NOT NULL REFERENCES public.churches(id) ON DELETE CASCADE,
    year       integer NOT NULL,
    last       integer NOT NULL DEFAULT 0,
    PRIMARY KEY ("churchId", year)
);
ALTER TABLE public.ra_counters ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.next_ra_number(p_church uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_code   text;
    v_year   integer := EXTRACT(YEAR FROM now())::integer;
    v_prefix text;
    v_seed   integer;
    v_next   integer;
BEGIN
    SELECT code INTO v_code FROM public.churches WHERE id = p_church;
    IF v_code IS NULL THEN
        RAISE EXCEPTION 'Unknown church %', p_church USING ERRCODE = 'P0002';
    END IF;
    v_prefix := 'RA/OGBA/' || v_code || '/' || v_year || '/';

    -- Seed from the highest numeric suffix already issued (ignores non-numeric ones such as .../ADMIN).
    SELECT COALESCE(MAX(substring("raNumber" FROM '([0-9]+)$')::integer), 0) INTO v_seed
    FROM public.users
    WHERE "raNumber" LIKE v_prefix || '%' AND "raNumber" ~ '/[0-9]+$';

    INSERT INTO public.ra_counters ("churchId", year, last) VALUES (p_church, v_year, v_seed)
    ON CONFLICT ("churchId", year) DO NOTHING;

    UPDATE public.ra_counters SET last = GREATEST(last, v_seed) + 1
    WHERE "churchId" = p_church AND year = v_year
    RETURNING last INTO v_next;

    RETURN v_prefix || lpad(v_next::text, 4, '0');
END;
$$;

-- Only the backend (service role) may call it.
REVOKE ALL ON FUNCTION public.next_ra_number(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_ra_number(uuid) TO service_role;
