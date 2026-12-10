# OGBA Royal Ambassadors Portal — Backend API

REST API for the Ogbomoso Goshen Baptist Association Royal Ambassadors portal: members, churches, ranks, exams,
results and (soon) programmes. The backend owns every business rule; the frontend only displays.

- **Stack:** Node 20+, Express 5, TypeScript (ESM), Supabase (Postgres) via `@supabase/supabase-js`, zod, pino, Vitest.
- **Auth:** JWT (cookie + `Authorization: Bearer`), bcrypt passwords. Roles: `RA`, `CHURCH_ADMIN`, `ASSOCIATION_OFFICER`, `SYSTEM_ADMIN`.
- **Hosting:** Render (API) + Supabase (database). Frontend lives in the sibling `FRONTEND` repo.

## Run locally

```bash
cp .env.example .env      # fill in the Supabase URL/keys and two long random secrets
npm install
npm run dev               # http://localhost:5000, health check at /health
```

First System Admin (once, on an empty database): `ADMIN_PASSWORD='choose-a-strong-one' npx tsx scripts/seedAdmin.ts`.
Without `ADMIN_PASSWORD` a random password is generated and printed once.

## Quality checks

| Command             | What it does                                                          |
| ------------------- | --------------------------------------------------------------------- |
| `npm run typecheck` | TypeScript, including tests                                           |
| `npm run lint`      | ESLint                                                                |
| `npm test`          | Vitest (unit + route-level tests; no network or real database needed) |
| `npm run build`     | Compile to `dist/`                                                    |
| `npm run check`     | All of the above — what CI runs on every pull request                 |

## Layout

```
src/
  domain/        pure business rules, fully unit-tested: grading, eligibility, roles, result visibility, exam clock
  validation/    zod schemas for every request body
  middleware/    auth, validate(), errorHandler, rate limits
  controllers/   HTTP handlers (thin)      routes/  route tables      services/  token, notifications, auth
db/
  migrations/    numbered SQL, applied in the Supabase SQL editor (see db/README.md)
tests/           Vitest; tests/helpers/fakeSupabase.ts is an in-memory stand-in for the Supabase client
```

## Rules that matter

- **Roles:** a user may only act on roles strictly below their own; church admins are confined to their church (`src/domain/roles.ts`).
- **Grading:** final score = exam % × 0.8 + LTC (0–10) + Hiking (0–10). An attempt stays _pending assessment_, never "failed",
  until LTC/Hiking are entered. Members see scores only when results are released, not withheld, and assessed.
- **Promotion exams:** a member may only sit the exam for their exact next rank.
- **Exam clock:** enforced on the server; late submissions only count answers autosaved in time.
- **Results are never deleted by deleting an exam:** archive it (status `COMPLETED`) instead.

## Environment

See `.env.example`. `JWT_EXPIRES_DAYS` controls how long a login lasts (default 30). In production the API trusts
Render's proxy header so rate limiting uses the real client IP.
