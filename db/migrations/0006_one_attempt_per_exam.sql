-- 0006: the live DB has no uniqueness on (userId, examId) (confirmed by introspection 2026-12-10), so two quick
-- "start exam" requests could create two attempts. Enforce one attempt per member per exam.
-- Fails (safely, nothing changes) if duplicates already exist: resolve them first with
--   SELECT "userId","examId",count(*) FROM exam_attempts GROUP BY 1,2 HAVING count(*)>1;
ALTER TABLE public.exam_attempts
    ADD CONSTRAINT exam_attempts_userid_examid_key UNIQUE ("userId", "examId");
