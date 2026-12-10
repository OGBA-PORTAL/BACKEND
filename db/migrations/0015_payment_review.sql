-- 0015: let the association close out a payment that was held for review (e.g. after refunding it in the Bachs dashboard).
-- The payment stays status REVIEW (money was received); the review queue is "REVIEW and not yet resolved".
ALTER TABLE public.online_payments
    ADD COLUMN IF NOT EXISTS "resolvedAt" timestamptz,
    ADD COLUMN IF NOT EXISTS "resolvedBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS resolution   text;
