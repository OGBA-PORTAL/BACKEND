-- 0014: exam fees by category.
--  exam_fee_rates : what an exam costs, by the rank level being sat (Junior / Intermediate / Senior). Editable.
--  exam_fees      : one row per member per sitting. A row is a voucher: paid once (online or recorded by the
--                   association), used up when the member starts the exam (attemptId set). A resit needs a new one.

CREATE TABLE IF NOT EXISTS public.exam_fee_rates (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    category   text NOT NULL UNIQUE,
    label      text NOT NULL,
    "minLevel" integer NOT NULL CHECK ("minLevel" >= 1),
    "maxLevel" integer NOT NULL CHECK ("maxLevel" >= "minLevel"),
    amount     numeric(12,2) NOT NULL CHECK (amount >= 0)
);

-- 999 = "up to the last rank", so a rank added later is still covered
INSERT INTO public.exam_fee_rates (category, label, "minLevel", "maxLevel", amount) VALUES
    ('JUNIOR',       'Junior Ambassador (Assistant Intern to Senior Intern)', 1, 3,   2000),
    ('INTERMEDIATE', 'Intermediate (Envoy to Dean)',                          4, 7,   3000),
    ('SENIOR',       'Senior (Ambassador to the last rank)',                  8, 999, 5000)
ON CONFLICT (category) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.exam_fees (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "userId"    uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "churchId"  uuid REFERENCES public.churches(id) ON DELETE SET NULL,
    "rankLevel" integer NOT NULL CHECK ("rankLevel" >= 1),
    category    text NOT NULL,
    amount      numeric(12,2) NOT NULL CHECK (amount >= 0),     -- price when the voucher was made
    status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PAID')),
    "paymentId" uuid,                                           -- online_payments.id of the checkout paying for it
    "paidMethod" text CHECK ("paidMethod" IN ('ONLINE','MANUAL')),
    "recordedBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "paidAt"    timestamptz,
    "attemptId" uuid,                                           -- set when the member starts the exam: voucher used
    "createdAt" timestamptz NOT NULL DEFAULT now()
);
-- one open voucher per member per rank
CREATE UNIQUE INDEX IF NOT EXISTS exam_fees_open_idx ON public.exam_fees ("userId", "rankLevel") WHERE "attemptId" IS NULL;
CREATE INDEX IF NOT EXISTS exam_fees_church_idx ON public.exam_fees ("churchId");
CREATE INDEX IF NOT EXISTS exam_fees_payment_idx ON public.exam_fees ("paymentId");

ALTER TABLE public.exam_fee_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_fees ENABLE ROW LEVEL SECURITY;

-- online payments can now be for exam fees, and can cover a list of things (one exam_fees id per member)
ALTER TABLE public.online_payments ADD COLUMN IF NOT EXISTS items jsonb;
ALTER TABLE public.online_payments DROP CONSTRAINT IF EXISTS online_payments_purpose_check;
ALTER TABLE public.online_payments
    ADD CONSTRAINT online_payments_purpose_check CHECK (purpose IN ('DUES','REGISTRATION','TEAM','EXAM_FEES'));
