-- 0011: annual dues. Each church owes the association one amount per year (not per member, not an event).
--  dues_years     : the year's standard amount and due date
--  church_dues    : one row per church per year (amount can be adjusted for one church, e.g. a waiver)
--  dues_payments  : every payment received (a ledger, so part-payments and receipts are traceable)

CREATE TABLE IF NOT EXISTS public.dues_years (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    year        integer NOT NULL UNIQUE CHECK (year BETWEEN 2000 AND 2100),
    amount      numeric(12,2) NOT NULL CHECK (amount >= 0),
    "dueDate"   date,
    note        text,
    "createdBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.church_dues (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "duesYearId"    uuid NOT NULL REFERENCES public.dues_years(id) ON DELETE CASCADE,
    "churchId"      uuid NOT NULL REFERENCES public.churches(id) ON DELETE CASCADE,
    "amountDue"     numeric(12,2) NOT NULL CHECK ("amountDue" >= 0),
    "amountPaid"    numeric(12,2) NOT NULL DEFAULT 0,
    "paymentStatus" text NOT NULL DEFAULT 'PENDING' CHECK ("paymentStatus" IN ('PENDING','PAID')),
    "paidAt"        timestamptz,
    "createdAt"     timestamptz NOT NULL DEFAULT now(),
    UNIQUE ("duesYearId", "churchId")
);

CREATE TABLE IF NOT EXISTS public.dues_payments (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "churchDuesId" uuid NOT NULL REFERENCES public.church_dues(id) ON DELETE CASCADE,
    amount         numeric(12,2) NOT NULL CHECK (amount > 0),
    note           text,
    "recordedBy"   uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dues_payments_row_idx ON public.dues_payments ("churchDuesId");

ALTER TABLE public.dues_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.church_dues ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dues_payments ENABLE ROW LEVEL SECURITY;
