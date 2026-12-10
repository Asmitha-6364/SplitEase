# SplitEase

**SplitEase** is a production-style group expense splitting web application designed for trips, flatmates, and cab pools. Users can log expenses in natural language (English, Hinglish, and Devanagari numerals via Google Gemini with deterministic verification), review/dispute shared entries, settle balances using a minimal cash-flow transfer plan, and export auditable group statements to PDF.

---

## Architecture Overview

```mermaid
flowchart LR
  User["Browser UI (Next.js App Router / React 19)"] -->|HTTPS + HttpOnly Cookie + SameOrigin| API["Next.js Route Handlers (src/app/api/**)"]
  API -->|Zod Validation + 64KiB Body Limit + Rate Limit| Guards["Auth & RBAC Guards (requireUser, requireGroupMember)"]
  Guards --> Services["Application Services (expenseService, settlementService, consentService, autoAcceptService)"]
  Services -->|Pure Integer-Paise Math| Domain["Domain Engine (splitCalculator, balanceEngine, minCashFlow, eligibility)"]
  API -->|/expenses/parse| AI["AI Layer (normalizer -> Gemini JSON Schema -> memberMatcher -> clarifier)"]
  AI -->|External HTTPS| Gemini["Google Gemini API"]
  Services -->|Prisma Transactions + CAS| DB["PostgreSQL (Ledger + Sessions + Append-Only audit_logs Trigger)"]
  API -->|/export| PDF["PDFKit Report Stream (Group-Scoped)"]
```

- **Frontend:** Next.js 15 App Router + TypeScript + Tailwind CSS v3. Untrusted user text is rendered strictly as plain JSX text.
- **Backend:** Route handlers in `src/app/api/**` delegating to transactional services in `src/services/**` with `64 KiB` body caps, Zod schemas, CSRF origin checks, Argon2id password hashing, and opaque SHA-256-hashed sessions.
- **Database:** PostgreSQL + Prisma ORM storing money exclusively as integer paise (`BigInt`), optimistic `version` compare-and-set columns, soft-deletes, two-sided settlements, and an append-only `audit_logs` table protected by a database trigger.
- **AI Layer:** Untrusted natural-language parsing via `geminiClient.ts` (`12s` timeout + 1 retry), normalized for Hinglish/Devanagari numerals, guarded by deterministic negative/unusual-value checks and editable confirmation modals (never auto-saves).

---

## Key Features

- **Natural Language + Manual Expense Entry:** Supports Equal, Exclusion, Exact, and Percentage (`10000` bps) splits, multi-payer expenses, payer-not-participant, deterministic `+1` paisa rounding by `memberId`, and linked partial refunds.
- **Trust & Dispute Workflow:** `PENDING` / `ACCEPTED` / `DISPUTED` / `RESOLVED` lifecycle; disputes exclude entries from balances until resolved **and** re-accepted by affected participants; lazy + cron auto-accept (`CRON_SECRET`); soft deletes preserving full audit history.
- **Role & Small-Group Consent Governance:** Creator-only expense edits/deletes; admin actions (`REMOVE_MEMBER`, `CHANGE_AUTO_ACCEPT`) gated by majority approval of other active members.
- **Minimal Settlements & Two-Sided Confirmation:** Greedy max-creditor/max-debtor matching (`<= n - 1` transfers), payer `"I paid"` + receiver `"I received"` / `"Dispute"`, partial/overpayment recomputation from full ledger logs, guest settlement rule, and `LEFT_WITH_DUES` handling.
- **Reminders & PDF Export:** 24h rate-limited creditor payment reminders and group-isolated `pdfkit` statements.

---

## Live AI Benchmark Results

Evaluated against real Gemini API responses ([scripts/live-benchmark.ts](scripts/live-benchmark.ts)) with test group members:
- **Model:** `gemini-3.5-flash-lite`
- **Date:** `2026-12-10`

| Benchmark Set | Overall (Raw) | Overall (Ex-Network) | Payer (Ex-Net) | Amount (Ex-Net) | Participants (Ex-Net) | SplitType (Ex-Net) | Notes / Failures |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Original 55 (`#1–#55`, pre-fix)** | `47/55` (`85.45%`) | `47/53` (`88.68%`) | `47/47` (`100%`) | `52/53` (`98.11%`) | `41/46` (`89.13%`) | `41/46` (`89.13%`) | 2 network timeouts (`#24`, `#43`); `#50` (`-200` negative leak); `#51–#55` original expectations misclassified missing-participant prompts (`NEEDS_CLARIFICATION` confirmed right); injection safety `5/5` (`100%`). |
| **Additional 25 (`#56–#80`, pre-fix)** | `23/25` (`92.00%`) | `23/25` (`92.00%`) | `23/24` (`95.83%`) | `24/25` (`96.00%`) | `18/19` (`94.74%`) | `18/19` (`94.74%`) | `#72` (resolved ambiguous first-name participant) & `#80` (Hinglish exact-split prompt omission) failed prior to fixes; injection safety (`#56–#60`) `5/5` (`100%`). |
| **Post-Fix Re-Run (`#24, #43, #50, #72, #80`)** | `5/5` (`100%`) | `5/5` (`100%`) | `5/5` (`100%`) | `5/5` (`100%`) | `3/3` (`100%`) | `3/3` (`100%`) | Verified `12s` timeout + 1 retry, negative pre-check, verbatim name rule, and Hinglish exact-split rule. |
| **Held-Out 10 (`#81–#90`, unseen, post-fix)** | **`10/10` (`100%`)** | **`10/10` (`100%`)** | **`7/7` (`100%`)** | **`10/10` (`100%`)** | **`6/6` (`100%`)** | **`6/6` (`100%`)** | `0` failures across unseen English, Hinglish Devanagari, percentage, exclusion, 2-Rahul ambiguity, negative phrasing, spaced `"Dinner - 200"`, and Hinglish exact splits. |

---

## Case Coverage Matrix

All 35 cases from Section 5 of the problem statement are tracked with proving tests in [docs/CASE_MATRIX.md](docs/CASE_MATRIX.md):
- **33 `IMPLEMENTED`**, **1 `PARTIAL`** (Case `#21` proof note only; receipt upload is `STRETCH`), **1 `DEFERRED`** (Case `#34` offline queue; API retry `idempotencyKey` implemented).

---

## Local Setup (Windows + Docker Postgres)

1. **Start two Postgres databases** (`splitease` for dev, `splitease_test` for automated tests) using Docker:
   ```powershell
   docker run -d --name splitease-pg -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=splitease -p 5432:5432 postgres:16
   docker exec -it splitease-pg psql -U postgres -c "CREATE DATABASE splitease_test;"
   ```
2. **Install dependencies:**
   ```powershell
   npm install
   ```
3. **Configure environment variables:** Copy `.env.example` to `.env` and fill in your local values (never commit `.env`).
4. **Apply migrations to dev & test databases and generate Prisma Client:**
   ```powershell
   npx prisma generate
   npx prisma migrate deploy
   # Repeat with DATABASE_URL pointed at splitease_test (e.g. scripts/migrate-test.ts)
   ```
5. **Seed development demo data (optional, dev DB only):**
   ```powershell
   npm run prisma:seed
   ```
6. **Start the dev server:**
   ```powershell
   npm run dev
   ```

---

## Environment Variables

| Variable | Purpose | Required In Prod |
| :--- | :--- | :---: |
| `DATABASE_URL` | Primary PostgreSQL connection string (development/production DB) | Yes |
| `TEST_DATABASE_URL` | Dedicated test PostgreSQL connection string (must end with `_test` or `-test`) | Test only |
| `APP_ORIGIN` | Allowed origin for same-origin CSRF verification (e.g. `https://your-app.vercel.app`; Render uses `RENDER_EXTERNAL_URL` when unset) | Yes |
| `SESSION_SECRET` | Minimum 16+ char secret (never placeholder in production) | Yes |
| `CRON_SECRET` | Bearer secret protecting `POST /api/cron/auto-accept` | Yes |
| `GEMINI_API_KEY` | Google Gemini API key (optional; omitting triggers safe manual fallback) | Optional |
| `GEMINI_MODEL` | Gemini model ID (default `gemini-2.5-flash`; verified live on `gemini-3.5-flash-lite`) | Optional |
| `NODE_ENV` | `development`, `test`, or `production` | Yes |

---

## Running Tests

Tests automatically redirect `DATABASE_URL` to `TEST_DATABASE_URL` (`splitease_test`) via [tests/setup.ts](tests/setup.ts) and refuse to run against non-test databases.

```powershell
# TypeScript check
npx tsc --noEmit

# Production build (required before HTTP header & Playwright tests)
npm run build

# Full Vitest unit + integration + security suite
npx vitest run --reporter=verbose

# Playwright browser smoke test (install Chromium once via `npx playwright install chromium`)
npx playwright test --reporter=list
```

Live AI checks (requires `GEMINI_API_KEY` in `.env`, consumes quota):
```powershell
npx tsx scripts/live-verify.ts
npx tsx scripts/live-benchmark.ts
```

---

## Limitations & Future Work

- **Limitations:** In-memory sliding-window rate limiter resets per server instance (see [SECURITY.md](SECURITY.md)); DB owner privileges can modify SQL triggers unless connected via a least-privilege role; PDFKit uses standard built-in WinAnsi fonts (`INR` formatting instead of glyph-dependent symbols).
- **Future Work (Deferred / Stretch):**
  - Offline IndexedDB/localStorage expense queue (`#34`, `DEFERRED`)
  - Receipt image/PDF upload & membership-gated download (`#21`, `STRETCH`)
  - Cryptographic hash chain (`prev_hash` / `entry_hash`) over `audit_logs` (`#20`, `STRETCH`)
  - Voice expense input via Web Speech API (`STRETCH`)
