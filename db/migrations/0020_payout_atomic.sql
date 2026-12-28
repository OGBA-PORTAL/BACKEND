-- 0020: recording a payout to an organisation is one locked step.
--   Before: the app read the balance, then inserted the PAYOUT row. Two requests at once (or a double-click) could both
--   pass the check and pay out more than is owed.
--   Now: record_org_payout() locks the organisation row, recomputes the balance, and inserts in one transaction. A
--   retry carrying the same idempotency key returns the first result and records nothing new.

ALTER TABLE public.org_ledger ADD COLUMN IF NOT EXISTS "idempotencyKey" text;
CREATE UNIQUE INDEX IF NOT EXISTS org_ledger_payout_key
    ON public.org_ledger ("organisationId", "idempotencyKey") WHERE "idempotencyKey" IS NOT NULL;

CREATE OR REPLACE FUNCTION public.record_org_payout(
    p_org uuid, p_amount numeric, p_reference text, p_note text, p_key text, p_actor uuid
) RETURNS TABLE (out_id uuid, out_balance numeric, out_duplicate boolean)
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
    v_balance numeric;
    v_id uuid;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'PAYOUT_INVALID_AMOUNT';
    END IF;
    PERFORM 1 FROM public.organisations WHERE id = p_org FOR UPDATE;   -- one payout per organisation at a time
    IF NOT FOUND THEN
        RAISE EXCEPTION 'ORG_NOT_FOUND';
    END IF;
    IF p_key IS NOT NULL THEN
        SELECT l.id INTO v_id FROM public.org_ledger l
         WHERE l."organisationId" = p_org AND l."idempotencyKey" = p_key;
        IF FOUND THEN
            SELECT COALESCE(SUM(l.amount), 0) INTO v_balance FROM public.org_ledger l WHERE l."organisationId" = p_org;
            RETURN QUERY SELECT v_id, v_balance, true;
            RETURN;
        END IF;
    END IF;
    SELECT COALESCE(SUM(l.amount), 0) INTO v_balance FROM public.org_ledger l WHERE l."organisationId" = p_org;
    IF p_amount > v_balance THEN
        RAISE EXCEPTION 'PAYOUT_EXCEEDS_BALANCE:%', v_balance;
    END IF;
    INSERT INTO public.org_ledger ("organisationId", kind, amount, reference, note, "createdBy", "createdAt", "idempotencyKey")
    VALUES (p_org, 'PAYOUT', -p_amount, p_reference, p_note, p_actor, now(), p_key)
    RETURNING id INTO v_id;
    RETURN QUERY SELECT v_id, v_balance - p_amount, false;
END;
$$;

-- only the backend (service role) may call it, never a browser with the public key
REVOKE ALL ON FUNCTION public.record_org_payout(uuid, numeric, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_org_payout(uuid, numeric, text, text, text, uuid) TO service_role;
