-- 0022: withdrawals from the payment gateway to the association's bank.
--   Bachs charges a flat fee on each withdrawal (₦50 at the time of writing). The system admin records each one so the
--   Payments report can show money received, gateway charges, withdrawn to the bank, and what still sits at the gateway.
CREATE TABLE IF NOT EXISTS public.gateway_withdrawals (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "withdrawnAt" timestamptz NOT NULL,
    amount        numeric(14,2) NOT NULL CHECK (amount > 0),   -- what reached the bank
    fee           numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),   -- what the gateway charged for the withdrawal
    reference     text,
    note          text,
    "recordedBy"  uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.gateway_withdrawals ENABLE ROW LEVEL SECURITY;   -- backend (service role) only
