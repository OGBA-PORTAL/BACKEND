-- Read-only. Run in the Supabase SQL editor to compare the live database with db/migrations.
-- 1) constraints and indexes
SELECT conrelid::regclass AS "table", conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('u', 'p', 'c')
ORDER BY 1, 2;

SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2;

-- 2) which tables have Row Level Security enabled (want: all true)
SELECT relname AS "table", relrowsecurity AS rls_enabled
FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1;

-- 3) any policies (expected: none)
SELECT schemaname, tablename, policyname, cmd FROM pg_policies WHERE schemaname = 'public';
