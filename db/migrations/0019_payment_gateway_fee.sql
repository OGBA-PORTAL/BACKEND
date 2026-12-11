-- 0019: what the payment gateway (Bachs) charges on each online payment, for the payments report.
--   online_payments.gatewayFee / gatewayFeeSource : a figure from Bachs (BACHS) or typed in by the system admin
--                                                  (MANUAL). While empty, the report estimates it from the rule below.
--   payment_settings                              : one row holding that rule (percentage + flat amount + cap).

ALTER TABLE public.online_payments
    ADD COLUMN IF NOT EXISTS "gatewayFee" numeric(12,2) CHECK ("gatewayFee" IS NULL OR "gatewayFee" >= 0),
    ADD COLUMN IF NOT EXISTS "gatewayFeeSource" text CHECK ("gatewayFeeSource" IS NULL OR "gatewayFeeSource" IN ('BACHS','MANUAL'));

CREATE TABLE IF NOT EXISTS public.payment_settings (
    id               integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    "gatewayPercent" numeric(6,3) CHECK ("gatewayPercent" IS NULL OR "gatewayPercent" >= 0),
    "gatewayFlat"    numeric(12,2) CHECK ("gatewayFlat" IS NULL OR "gatewayFlat" >= 0),
    "gatewayCap"     numeric(12,2) CHECK ("gatewayCap" IS NULL OR "gatewayCap" >= 0),
    "updatedBy"      uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "updatedAt"      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.payment_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.payment_settings ENABLE ROW LEVEL SECURITY;
