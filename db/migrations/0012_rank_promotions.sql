-- 0012: rank promotions done at RA Week. One row per promotion, so there is a history and a member can never be
-- promoted twice for the same passed attempt.

CREATE TABLE IF NOT EXISTS public.rank_promotions (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "programmeId"  uuid REFERENCES public.programmes(id) ON DELETE SET NULL,
    "userId"       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    "attemptId"    uuid REFERENCES public.exam_attempts(id) ON DELETE SET NULL,
    "fromRankId"   uuid REFERENCES public.ranks(id),
    "toRankId"     uuid NOT NULL REFERENCES public.ranks(id),
    "promotedBy"   uuid REFERENCES public.users(id) ON DELETE SET NULL,
    "createdAt"    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS rank_promotions_attempt_idx ON public.rank_promotions ("attemptId") WHERE "attemptId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS rank_promotions_programme_idx ON public.rank_promotions ("programmeId");
ALTER TABLE public.rank_promotions ENABLE ROW LEVEL SECURITY;
