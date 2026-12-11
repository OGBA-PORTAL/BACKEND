-- 0018: candidates pay for an organisation's exam; the organisation is owed the price minus our fee per head.
--  exam_entries    : one per (exam, candidate): the price at the time, our fee, what the organisation gets, PENDING|PAID.
--  online_payments : purpose ORG_EXAM; organisationId, platformFee (ours) and orgAmount (theirs) are fixed at checkout.
--  org_ledger      : what we owe each organisation. CHARGE rows credit it when a payment settles (once per payment),
--                    PAYOUT rows (negative) are recorded when we pay them out, ADJUSTMENT for corrections.
--                    Balance owed = sum(amount).

CREATE TABLE IF NOT EXISTS public.exam_entries (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "examId"         uuid NOT NULL REFERENCES public.exams(id) ON DELETE CASCADE,
    "userId"         uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "organisationId" uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
    amount           numeric(12,2) NOT NULL CHECK (amount >= 0),
    "platformFee"    numeric(12,2) NOT NULL DEFAULT 0 CHECK ("platformFee" >= 0),
    "orgAmount"      numeric(12,2) NOT NULL DEFAULT 0 CHECK ("orgAmount" >= 0),
    status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID')),
    "paymentId"      uuid REFERENCES public.online_payments(id) ON DELETE SET NULL,
    "paidAt"         timestamptz,
    "createdAt"      timestamptz NOT NULL DEFAULT now(),
    UNIQUE ("examId", "userId")
);
CREATE INDEX IF NOT EXISTS exam_entries_org_idx ON public.exam_entries ("organisationId");

ALTER TABLE public.online_payments
    ADD COLUMN IF NOT EXISTS "organisationId" uuid REFERENCES public.organisations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "platformFee" numeric(12,2),
    ADD COLUMN IF NOT EXISTS "orgAmount" numeric(12,2);
ALTER TABLE public.online_payments DROP CONSTRAINT IF EXISTS online_payments_purpose_check;
ALTER TABLE public.online_payments
    ADD CONSTRAINT online_payments_purpose_check
    CHECK (purpose IN ('DUES','REGISTRATION','TEAM','EXAM_FEES','ORG_EXAM'));
CREATE INDEX IF NOT EXISTS online_payments_org_idx ON public.online_payments ("organisationId") WHERE "organisationId" IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.org_ledger (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "organisationId" uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
    kind             text NOT NULL CHECK (kind IN ('CHARGE','PAYOUT','ADJUSTMENT')),
    amount           numeric(12,2) NOT NULL,   -- CHARGE positive, PAYOUT negative
    "paymentId"      uuid REFERENCES public.online_payments(id) ON DELETE SET NULL,
    reference        text,
    note             text,
    "createdBy"      uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS org_ledger_org_idx ON public.org_ledger ("organisationId", "createdAt" DESC);
-- one credit per payment, however many times a webhook is redelivered
CREATE UNIQUE INDEX IF NOT EXISTS org_ledger_charge_once ON public.org_ledger ("paymentId") WHERE kind = 'CHARGE';

ALTER TABLE public.exam_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.org_ledger   ENABLE ROW LEVEL SECURITY;
