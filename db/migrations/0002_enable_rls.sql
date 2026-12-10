-- 0002: enable Row Level Security on every core table (audit finding B7).
--
-- The backend connects with the service-role key, which bypasses RLS, so nothing changes for the app.
-- With RLS on and no policies, the public anon key (which is visible in any browser) can no longer read or write
-- these tables through Supabase's REST API. Idempotent.

ALTER TABLE public.churches       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ranks          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exams          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_attempts  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs     ENABLE ROW LEVEL SECURITY;
