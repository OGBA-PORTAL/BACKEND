-- 0013: online payments through Bachs.
--  online_payments : one row per checkout we start (the row id is the reference sent to Bachs). A payment settles the
--                    same ledgers as the manual "record payment" screens (church_dues + dues_payments,
--                    programme_registrations, programme_teams) exactly once.
--  payment_events  : Bachs webhook event ids already handled (deliveries are at-least-once).

CREATE TABLE IF NOT EXISTS public.online_payments (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    purpose          text NOT NULL CHECK (purpose IN ('DUES','REGISTRATION','TEAM')),
    "targetId"       uuid NOT NULL,            -- church_dues.id | programme_registrations.id | programme_teams.id
    "programmeId"    uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
    "churchId"       uuid REFERENCES public.churches(id) ON DELETE SET NULL,
    "payerId"        uuid REFERENCES public.users(id) ON DELETE SET NULL,
    amount           numeric(12,2) NOT NULL CHECK (amount > 0),
    currency         text NOT NULL,
    "idempotencyKey" text NOT NULL UNIQUE,
    "checkoutId"     text UNIQUE,
    "checkoutUrl"    text,
    status           text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID','EXPIRED','REVIEW')),
    "chargeId"       text,
    "reviewReason"   text,                      -- set when money arrived but could not be applied automatically
    "createdAt"      timestamptz NOT NULL DEFAULT now(),
    "paidAt"         timestamptz
);
CREATE INDEX IF NOT EXISTS online_payments_target_idx ON public.online_payments ("purpose", "targetId");
CREATE INDEX IF NOT EXISTS online_payments_status_idx ON public.online_payments (status);

CREATE TABLE IF NOT EXISTS public.payment_events (
    id           text PRIMARY KEY,
    type         text NOT NULL,
    "receivedAt" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.online_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
