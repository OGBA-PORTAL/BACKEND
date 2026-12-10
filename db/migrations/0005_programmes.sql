-- 0005: programmes (annual dues, LTC, camp, hiking, convention, love feast, …) — P8.
-- No payment-gateway dependency: paid programmes are settled by an admin recording the payment.

CREATE TABLE IF NOT EXISTS public.programmes (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    title                  text NOT NULL,
    type                   text NOT NULL DEFAULT 'OTHER'
        CHECK (type IN ('ANNUAL_DUES','LTC','CAMP','HIKING','CONVENTION','LOVE_FEAST','OTHER')),
    description            text,
    "imageUrl"             text,
    "startsAt"             timestamptz,
    "endsAt"               timestamptz,
    venue                  text,
    "registrationDeadline" timestamptz,
    capacity               integer CHECK (capacity IS NULL OR capacity > 0),
    fee                    numeric(12,2) CHECK (fee IS NULL OR fee >= 0),   -- NULL or 0 = free
    "isJoint"              boolean NOT NULL DEFAULT false,                  -- Lydia Ambassadors attend as guests
    status                 text NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT','PUBLISHED','CLOSED','CANCELLED')),
    "createdBy"            uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"            timestamptz NOT NULL DEFAULT now(),
    "updatedAt"            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.programme_registrations (
    id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "programmeId"         uuid NOT NULL REFERENCES public.programmes(id) ON DELETE CASCADE,
    "userId"              uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "registeredBy"        uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "paymentStatus"       text NOT NULL DEFAULT 'NOT_REQUIRED'
        CHECK ("paymentStatus" IN ('NOT_REQUIRED','PENDING','PAID')),
    "amountPaid"          numeric(12,2) NOT NULL DEFAULT 0,
    "paidAt"              timestamptz,
    "paymentNote"         text,
    "paymentRecordedBy"   uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "checkedInAt"         timestamptz,
    "checkedInBy"         uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"           timestamptz NOT NULL DEFAULT now(),
    UNIQUE ("programmeId", "userId")
);
CREATE INDEX IF NOT EXISTS programme_registrations_user_idx ON public.programme_registrations ("userId");

CREATE TABLE IF NOT EXISTS public.programme_guests (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "programmeId"  uuid NOT NULL REFERENCES public.programmes(id) ON DELETE CASCADE,
    name           text NOT NULL,
    organisation   text NOT NULL DEFAULT 'Lydia Ambassadors',
    "addedBy"      uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "checkedInAt"  timestamptz,
    "createdAt"    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS programme_guests_programme_idx ON public.programme_guests ("programmeId");

ALTER TABLE public.programmes              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programme_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.programme_guests        ENABLE ROW LEVEL SECURITY;
