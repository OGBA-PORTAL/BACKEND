-- 0008: AI exam monitoring (P3). Events are recorded per attempt; snapshots live in a PRIVATE bucket
-- (`proctor-snapshots`, created by the backend on first use) and are purged after 30 days by the backend.

CREATE TABLE IF NOT EXISTS public.proctor_events (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "attemptId"    uuid NOT NULL REFERENCES public.exam_attempts(id) ON DELETE CASCADE,
    "userId"       uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    type           text NOT NULL CHECK (type IN
        ('FACE_MISSING','MULTIPLE_FACES','LOOKING_AWAY','TAB_SWITCH','FULLSCREEN_EXIT',
         'CAMERA_OK','CAMERA_DENIED','CAMERA_UNAVAILABLE')),
    counted        boolean NOT NULL DEFAULT false,      -- true = counted as a warning toward auto-submit
    detail         text,
    "snapshotPath" text,
    "createdAt"    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS proctor_events_attempt_idx ON public.proctor_events ("attemptId", "createdAt");
CREATE INDEX IF NOT EXISTS proctor_events_snapshot_idx ON public.proctor_events ("createdAt") WHERE "snapshotPath" IS NOT NULL;
ALTER TABLE public.proctor_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.exam_attempts
    ADD COLUMN IF NOT EXISTS "violationCount" integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "cameraStatus"   text NOT NULL DEFAULT 'UNKNOWN'
        CHECK ("cameraStatus" IN ('UNKNOWN','ACTIVE','DENIED','UNAVAILABLE')),
    ADD COLUMN IF NOT EXISTS "autoSubmitted"  boolean NOT NULL DEFAULT false;
