# Production Deployment Guide (`Neon PostgreSQL` + `Vercel` / `Render`)

SplitEase has a standard Next.js 15 App Router backend + PostgreSQL database, deployable on **Vercel** or **Render** paired with **Neon** managed PostgreSQL.

## 1. Provision Neon PostgreSQL & Least-Privilege Role

1. Create a Neon project and database (e.g., `splitease_prod`).
2. Note the pooled/direct connection string (keep it secret; never paste it into source control).
3. *(Recommended security hardening)* Create a limited application role (`splitease_app`) with `SELECT, INSERT, UPDATE, DELETE` privileges on tables/sequences, and **without** superuser/table-owner rights so the application connection cannot drop or disable the `trg_audit_logs_immutable` trigger on `audit_logs`. Use the owner connection only during CI/CD migrations.

## 2. Configure Environment Variables

In your hosting provider dashboard (Vercel Project Settings -> Environment Variables, or Render Environment tab), configure:

- `NODE_ENV`: `production`
- `DATABASE_URL`: Production PostgreSQL connection string (`?sslmode=require`)
- `APP_ORIGIN`: Exact canonical public URL of your app, without a trailing slash (e.g., `https://splitease.example.com`)
- `SESSION_SECRET`: Randomly generated `>= 32` character secret (`openssl rand -hex 32`)
- `CRON_SECRET`: Separate randomly generated `>= 32` character secret (`openssl rand -hex 32`)
- `GEMINI_API_KEY`: Optional Google Gemini API key (if omitted, AI parsing safely falls back to `AI_UNAVAILABLE` manual entry)
- `GEMINI_MODEL`: Optional model override (e.g. `gemini-2.5-flash` or `gemini-3.5-flash-lite`)

> Never configure `TEST_DATABASE_URL` or run `prisma/seed.ts` against production. `src/instrumentation.ts` enforces at runtime that `SESSION_SECRET` and `CRON_SECRET` are present and non-placeholder when `NODE_ENV=production`.

## 3. Run Database Migrations (Including `audit_logs` Trigger)

Run Prisma migrations using the owner/migration database URL before serving traffic:

```bash
npx prisma migrate deploy
```

This applies:
- `202612100001_init` (tables, constraints, partial indexes, and the `trg_audit_logs_immutable` PostgreSQL trigger)
- `202612100002_settlement_idempotency` (settlement idempotency column & unique partial index)

Confirm both migrations show `Applied` and verify via `psql` that `trg_audit_logs_immutable` exists on `audit_logs`.

## 4. Scheduled Auto-Accept Cron Setup (Optional)

SplitEase evaluates overdue `PENDING` expenses (`autoAcceptAt <= now`) **lazily whenever balances or expenses are loaded**, so timely auto-acceptance works even on free tiers without frequent cron runs.

If you also want background auto-acceptance when nobody opens the app:
- Configure a scheduled POST request (Vercel Cron, GitHub Actions, or Render Cron Job) calling:
  - **Endpoint:** `POST https://<your-domain>/api/cron/auto-accept`
  - **Header:** `Authorization: Bearer <YOUR_CRON_SECRET>`
  - **Recommended frequency:** Hourly (or daily on Vercel Hobby tier)

## 5. Build & Start Commands

- **Install:** `npm ci`
- **Build:** `npx prisma generate && npm run build`
- **Start (Render / Node host):** `npm run start`

## 6. Post-Deploy Verification Checklist

- [ ] `GET /api/health` returns `200 { "status": "ok", "db": "connected" }`.
- [ ] HTTPS redirect active; `POST /api/auth/register` sets `HttpOnly`, `SameSite=Lax`, and `Secure` cookie flags.
- [ ] Security headers present (`Content-Security-Policy` without `unsafe-eval`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`).
- [ ] Cross-origin `POST` from a foreign `Origin` returns `403`.
- [ ] `POST /api/cron/auto-accept` without `Authorization` returns `401`; with valid `Bearer CRON_SECRET` returns `200`.
- [ ] Registered user can create a group, invite another user, add/accept/dispute an expense, confirm a settlement, and download a valid PDF via `/api/groups/[groupId]/export`.
- [ ] Connect application runtime with the restricted DB role (not table owner) and confirm direct `UPDATE audit_logs` fails.
