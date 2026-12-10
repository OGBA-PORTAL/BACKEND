-- 0001: record WHEN an attempt was assessed (LTC/Hiking entered).
--
-- Why: exam_attempts.passed defaults to false, so "not assessed yet" and "failed" were indistinguishable
-- (audit finding A3). `assessedAt IS NULL` now unambiguously means "pending assessment".
-- Safe to run on a populated table: existing attempts that already have an assessment get a timestamp.

ALTER TABLE public.exam_attempts
    ADD COLUMN IF NOT EXISTS "assessedAt" timestamptz;

-- Treat attempts that were already assessed as assessed (any LTC/Hiking score entered).
UPDATE public.exam_attempts
SET "assessedAt" = COALESCE("updatedAt", now())
WHERE "assessedAt" IS NULL
  AND status = 'SUBMITTED'
  AND (COALESCE("ltcScore", 0) > 0 OR COALESCE("hikingScore", 0) > 0);
