# Database

Supabase (Postgres). The backend uses the service-role key; the browser never talks to Supabase directly.

- `migrations/` — numbered, append-only. Apply new files in order in the Supabase SQL editor (Dashboard → SQL Editor).
    - `0000_baseline.sql` — core schema as of 2026-12-10 (idempotent)
    - `0001_exam_attempts_assessed_at.sql` — `assessedAt` marks an attempt as assessed (fixes "Failed before assessment")
    - `0002_enable_rls.sql` — Row Level Security on all tables
- `introspect.sql` — read-only queries to compare the live database with these files.
- `legacy/` — the old `update_schema_v*.sql` files, kept for history only. **Do not run them**; the baseline supersedes them.

Rules: never edit an applied migration — add a new numbered file. The live database is the source of truth; if the repo and the
live schema ever disagree, fix the repo (see tasks/lessons.md).
