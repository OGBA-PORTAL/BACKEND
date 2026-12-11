-- 0016: part payments, and the association's "allow exams" permission for partly-paid items.
--  church_dues       : examsAllowedAt/By = the association lets this church's members sit exams this year although
--                      the dues are only part paid.
--  exam_fees         : amountPaid tracks part payments of a member's exam fee (status flips to PAID when covered);
--                      allowedAt/By = the association lets this member sit although the fee is only part paid.
--  online_payments   : instalment = which share the payer chose; itemAmounts = what each exam fee in the checkout was
--                      charged, so settling applies exactly what was paid.
ALTER TABLE public.church_dues
    ADD COLUMN IF NOT EXISTS "examsAllowedBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "examsAllowedAt" timestamptz;

ALTER TABLE public.exam_fees
    ADD COLUMN IF NOT EXISTS "amountPaid" numeric(12,2) NOT NULL DEFAULT 0 CHECK ("amountPaid" >= 0),
    ADD COLUMN IF NOT EXISTS "allowedBy" uuid REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS "allowedAt" timestamptz;
UPDATE public.exam_fees SET "amountPaid" = amount WHERE status = 'PAID' AND "amountPaid" = 0;

ALTER TABLE public.online_payments
    ADD COLUMN IF NOT EXISTS instalment text,
    ADD COLUMN IF NOT EXISTS "itemAmounts" jsonb;
