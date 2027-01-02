-- 0023: the payer pays the gateway's charge on top of the price.
--   online_payments."payerFee"  : the charge added to the price at checkout (0 for payments made before this change).
--                                 The checkout total is amount + payerFee; only "amount" is credited to dues/fees.
--   online_payments."payMethod" : how the payer chose to pay (CARD or TRANSFER), which fixed the charge.

ALTER TABLE public.online_payments
    ADD COLUMN IF NOT EXISTS "payerFee" numeric(12,2) NOT NULL DEFAULT 0 CHECK ("payerFee" >= 0),
    ADD COLUMN IF NOT EXISTS "payMethod" text CHECK ("payMethod" IS NULL OR "payMethod" IN ('CARD','TRANSFER'));
