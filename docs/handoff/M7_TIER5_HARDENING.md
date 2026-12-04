# M7 Tier 5 - White-Box Adversarial Hardening & Integrity Audit (`F27`)

**Status:** DONE (verified 2026-12-04). This is the closing record of milestone M7. Companion docs: `HANDOFF.md` (state + resume), `docs/handoff/TEST_READY.md` (how to run the gate), `docs/architecture/03-inventory-and-accounting-ledgers.md` (append-only contract, section 6 global lock order) and `docs/architecture/04-database-erd-reference.md` (triggers, indexes).

## 1. Process

1. **Three adversarial audits** against the real implementation (not the spec):
   - **R1 - security** (auth, sessions, enumeration, CORS, rate limiting).
   - **R2 - ledger / business invariants** (posting, reversals, lineage, FX, periods, thresholds).
   - **R3 - whole-project integrity** (config, supply chain, headers, DB-level guarantees, uploads).
2. **Fixes** in three parallel backend streams plus a frontend stream.
3. **Two review rounds** over the fixes (the second round found and closed the items listed under "Review round").
4. **Final gate** on a fresh database (section 6): 84/84 files, 407/407 tests, 0 skipped, 0 failed.

New E2E coverage lives in `tests/e2e/tier5-hardening/` (11 test files, 62 tests: `r1-auth-hardening`, `r2-adjustment-gl`, `r2-fx-settlement`, `r2-ledger-ownership`, `r2-lock-order-and-recovery`, `r2-mwa-reversal`, `r2-p2p-lineage`, `r2-period-lock`, `r2-sales-lineage`, `r2-year-rollover`, `r3-config-hardening`) plus the shared helper `tests/e2e/helpers/ledger-invariants.ts` (post-run invariant queries) and unit specs in `apps/api/src/__tests__/` (`login-hardening`, `env-validation`, `exception-filter-pg`, `ledger-hardening`, `commercial-integrity`).

## 2. Findings -> fixes

### R1 - Security

| Finding | Fix |
|---|---|
| No brute-force protection on login/refresh | `@nestjs/throttler` per-IP/per-route buckets (`apps/api/src/common/throttle/throttle.config.ts`: global, `POST /auth/login` per IP+e-mail and per IP, `POST /auth/refresh`; all `THROTTLE_*` env-tunable) returning `429`; per-account lockout after `LOGIN_MAX_FAILED_ATTEMPTS` wrong passwords for `LOGIN_LOCKOUT_MINUTES`, counted atomically BEFORE bcrypt (`login-lockout.ts`); locked accounts get the same generic `401`; admin clears a lock with `POST /iam/users/:id/unlock` (`iam:user:manage`, audited) |
| Login timing / response differences enumerated valid e-mails | Constant-work login path (dummy bcrypt compare for unknown/inactive/locked users) and a single generic `401` for every failure mode |
| Permissive CORS | Explicit allow-list from `CORS_ORIGINS` (required in production, `*` rejected), credentials never allowed cross-origin (bearer-token auth) |

### R2 - Ledger / business invariants

| Finding | Fix |
|---|---|
| Base-currency documents accepted an arbitrary exchange rate | Base currency forces rate `1`; another rate is `422` (`enforceBaseCurrencyRate`) |
| Generic reversal endpoints could reverse document-owned journals/vouchers (bypassing the owning document's state, `paidAmount`, lineage) | Generic `POST /accounting/journals/:id/reverse` accepts only manual journals; generic stock voucher reversal accepts only stand-alone `STOCK_ADJUSTMENT` / `STOCK_TRANSFER`; everything else is `409` and must go through the owning document |
| Stock adjustments changed inventory value without any GL entry | Adjustments post `Dr 1130 / Cr 5120` (or reverse) in the same transaction; response carries `journalEntryId` / `journalEntryNumber`; reversing the voucher reverses the journal |
| Reversal numbering gaps / reuse of the original series | Reversal vouchers draw from a dedicated gapless `STKR` series |
| MWA corruption (reversing a consumed receipt, partial-cost reversal) | Reversal that would make quantity/value negative is `409`; reversal date cannot precede the original; rounding residue absorbed by a correction line |
| Sales/purchasing lineage: over-delivery, over-invoicing, over-crediting | Cumulative caps per item across POSTED children (DN/INV/CN against their source), `credited_amount` running total on invoices/bills |
| Period close vs concurrent posting race | Posting takes the fiscal period `FOR SHARE`, close takes `FOR UPDATE` |
| Fiscal year rollover (sequences missing for the next year) | `createFiscalYear`/`createBranch` and `ensureSequenceForDate` provision all counters, including `STKR` |
| Approval thresholds compared document-currency amounts | Thresholds compare the base-currency amount |
| No realized FX gain/loss on foreign-currency settlements | AR/AP cleared at the invoice/bill rate, cash leg at the payment rate, difference to `4210` (gain) / `5220` (loss) |
| Manual journals could hit control accounts and carried no provenance | Control accounts (AR/AP/Inventory/GRNI) need the new `accounting:journal:post_control`; manual journals are stamped `ACCOUNTING` / `MANUAL_JOURNAL` |
| Reversal dates before the original posting date | Rejected (`assertReversalDateNotBeforeOriginal`) |
| Payment currency not checked against the bank/cash account | Payment currency must match the account's currency |
| Numeric overflow (`numeric(19,4)` / `(19,6)`) produced `500`s | Range assertions (`422`) plus PG `22003` mapped to `422` |

### R3 - Whole-project integrity

| Finding | Fix |
|---|---|
| Forgeable JWT: hard-coded fallback secret, env never validated | `apps/api/src/common/config/env.ts` `validateEnv()` at boot: production-strict by default (secret >= 32 chars, not a placeholder; `DATABASE_URL` with non-default password; `CORS_ORIGINS`; non-default S3 creds with `STORAGE_DRIVER=s3`; `TRUST_PROXY=true` rejected). `JWT_REFRESH_SECRET` removed (refresh tokens are opaque random values) |
| Turbo telemetry on, env not passed through | `TURBO_TELEMETRY_DISABLED=1` / `DO_NOT_TRACK=1` set in scripts and `.env.example`; `turbo.json` `globalPassThroughEnv` lists the runtime variables |
| Web had no CSP / security headers | `apps/web/security-headers.mjs` (CSP, `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`) applied by `next.config.mjs` |
| Append-only guarantees existed only in application code | `packages/database/src/harden.sql` (`pnpm db:harden`): BEFORE UPDATE/DELETE/TRUNCATE triggers on `journal_entry_lines`, `stock_ledger_entries`, `audit_logs`, and a guard on `journal_entries` (only POSTED -> REVERSED with `reversed_by_entry_id`); `ON DELETE RESTRICT` FKs; unique partial index `uq_journal_entries_reversal_of` (one contra per journal); trigger violations map to `409` |
| Unbounded uploads | Multer `limits` (`MAX_ATTACHMENT_BYTES`, default 10 MiB, 1 file, 10 fields) -> `413` |
| `.npmrc` held keys pnpm 11 ignores | Dead keys removed (pnpm 11 reads only registry/auth settings from `.npmrc`) |
| `db:push --force` dropped vertical tables | `drizzle.config.ts` `tablesFilter: ['!v_*']` |
| Dev credentials usable in production | Production credential guards (see R3 row 1), compose binds all ports to `127.0.0.1`, Redis requires a password, MinIO image pinned, Swagger off in production unless `SWAGGER_ENABLED=1` |

### Review round (second pass over the fixes)

| Finding | Fix |
|---|---|
| Lockout counter race (read-modify-write) | Atomic increment before bcrypt |
| `NODE_ENV` typo/unset silently ran as development | Strict `NODE_ENV`: only `development`/`test` (or `ALLOW_INSECURE_DEV_SECRETS=1`) allow dev fallbacks; everything else is production-strict. `start` forces production, `start:dev-local` forces development |
| Deadlocks (`40P01`) between posting and reversal flows | One global lock order (`docs/architecture/03` section 6): documents -> original ledger rows -> fiscal period -> stock balances (sorted, `preLockBalances`) -> counters -> journal counter last; document reversals now reverse stock before the journal |
| Recovering a negative-stock position left inventory value wrong | True-up leg (Dr/Cr `1130` vs `5110`) so GL Inventory equals stock value |
| Credit/debit notes could use a different FX rate than their invoice/bill | CN/DN inherit and must equal the source document's rate |
| `credited_amount` unset for rows posted before the column existed | Idempotent backfill inside `harden.sql` |
| Slow lineage lookups | Indexes on child-document `source_document_id` |
| Rounding residue on receipt reversal | Absorbed by a correction line on the contra journal |

### What held (attacked, no defect found)

JWT tampering (alg/none, wrong secret, expired, claim swaps) · IDOR and tenant isolation across company/branch (read and write paths) · print/HTML XSS (EN/AR templates escape) · attachment path traversal · concurrency on double-post, double-reversal, over-allocation and negative stock (row locks hold) · gapless sequences under parallel creation.

## 3. Operational changes (what a developer must do)

- **`db:harden`** - `pnpm db:harden` (= `pnpm --filter @erp/database db:harden`) applies `harden.sql`. Run it **after every `db:push` / `db:migrate`** (drizzle does not create triggers). Idempotent; includes the `credited_amount` backfill. `db:seed` does not depend on it.
- **Existing databases** need `db:push` (new columns/indexes/FKs) -> `db:seed` (new permission, `STKR` series) -> `db:harden`.
- **New permission** `accounting:journal:post_control` (seeded to ADMIN via `*:*:*` and FINANCE_MANAGER; withheld from ACCOUNTANT). Seed totals: 85 permissions = 81 core + 4 vertical.
- **`STKR`** reversal series (per branch / fiscal year).
- **`POST /iam/users/:id/unlock`** (`iam:user:manage`).
- **Environment** (see `.env.example`): `CORS_ORIGINS`, `TRUST_PROXY`, `SWAGGER_ENABLED`, `ALLOW_INSECURE_DEV_SECRETS`, `THROTTLE_TTL_SECONDS`, `THROTTLE_LIMIT`, `THROTTLE_LOGIN_TTL_SECONDS`, `THROTTLE_LOGIN_LIMIT`, `THROTTLE_LOGIN_IP_TTL_SECONDS`, `THROTTLE_LOGIN_IP_LIMIT`, `THROTTLE_REFRESH_TTL_SECONDS`, `THROTTLE_REFRESH_LIMIT`, `LOGIN_MAX_FAILED_ATTEMPTS`, `LOGIN_LOCKOUT_MINUTES`, `PG_POOL_MAX`, `PG_IDLE_TIMEOUT_MS`, `PG_CONNECTION_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `MAX_ATTACHMENT_BYTES`, `POSTGRES_USER/PASSWORD/DB/PORT`, `REDIS_PORT`, `REDIS_PASSWORD`, `MINIO_API_PORT`, `MINIO_CONSOLE_PORT`, `TURBO_TELEMETRY_DISABLED`, `DO_NOT_TRACK`. **Removed:** `JWT_REFRESH_SECRET`.
- **Boot is production-strict by default.** `pnpm --filter @erp/api start` forces `NODE_ENV=production` and refuses the `.env.example` placeholders; use `start:dev-local` (or `dev`) locally.
- **Build:** do not export `NODE_ENV=development` for `pnpm build` (`next build` fails); only the API start script sets it.

## 4. API contract changes

| Area | Change |
|---|---|
| Auth | `POST /auth/login` and `/auth/refresh` -> `429` when throttled; locked accounts get the generic `401`; new `POST /iam/users/:id/unlock` -> `{ data: { id, unlocked: true } }` |
| Uploads | `POST /attachments` -> `413` above `MAX_ATTACHMENT_BYTES` |
| Error mapping (PG) | `23505` -> `409`; `23503` -> `409` (still referenced) / `400`; `40001`/`40P01` -> `409` (retryable); `23000` (append-only trigger) -> `409`; `57014`/`55P03` -> `503` (retryable); `22003` and `23514` -> `422`; `22P02` -> `400` |
| Stock adjustment `POST /inventory/adjustments` | Response adds `journalEntryId`, `journalEntryNumber` |
| Stock transfer `POST /inventory/transfers` | Response adds `journalEntryId` (non-null only when a negative-position true-up posted) |
| Stock voucher reverse `POST /inventory/vouchers/:voucherType/:voucherId/reverse` | Only stand-alone `STOCK_ADJUSTMENT` / `STOCK_TRANSFER` (else `409`); response `voucherNumber` is from `STKR`, adds `contraJournalEntryId` |
| Manual journals | `POST /accounting/journals` on AR/AP/Inventory/GRNI control accounts needs `accounting:journal:post_control`; generic reverse accepts manual journals only |
| Credit / debit notes | Must reference a POSTED INVOICE / BILL (`sourceDocumentId`, enforced at post: `422`), same partner and currency, rate equal to the source's, cumulative total <= source grand total and returned quantities <= invoiced; posting is `409` when it would drive the open balance below zero |
| Open balance | `grandTotal - paidAmount - creditedAmount` (invoices and bills expose `creditedAmount`) |
| Base currency | Rate other than `1` for a base-currency document -> `422` |
| Treasury | Payment currency must match the bank/cash account; foreign-currency settlements post realized FX gain/loss (`4210` / `5220`) |

## 5. Known issues / deferred

1. **Segregation of duties:** a user can create, approve and post their own document/payment (self-approval allowed).
2. **Posting-date override:** the client-supplied posting date has no bounds beyond the open fiscal period.
3. **Draft-number gaps:** gapless numbers are allocated at draft creation, so deleted/abandoned drafts leave gaps.
4. **Fully paid invoice/bill cannot be credited/debited** until the payment is unallocated (no customer/supplier credit ledger).
5. **CSP `script-src 'unsafe-inline'`:** needed by Next 15 prerendered bootstrap scripts (no `unsafe-eval` in production). Upgrade path: nonce + `strict-dynamic` via middleware (requires dynamic rendering).
6. **Throttler is in-memory per process:** limits are per API instance; use a shared store before scaling out.
7. **MinIO image tag pinned but unverified** (optional `storage` compose profile).
8. **One intermittent f22 job-order reverse failure** seen once under artificially short (40 s) access tokens; not reproduced under default token lifetime.
9. **Suite needs a fresh DB per run** (tests mutate seed data).
10. **Redis container is unused by the API** (reserved; no `ioredis` dependency).
11. **SMTP dispatcher only logs** (no real delivery).
12. Reversal inflow that would recover a negative position at a lower cost is rejected (`422`) rather than trued-up (see doc 03 section 4).

## 6. Final verification (2026-12-04)

Fresh Docker Postgres (host port `5433` on the verifying machine via `POSTGRES_PORT`) -> `db:push --force` -> `db:seed` -> `db:harden` -> `pnpm build` (no `NODE_ENV` exported) -> API `pnpm --filter @erp/api start:dev-local` with `DATABASE_URL` set and **default throttle settings** (no `THROTTLE_*`) -> web `pnpm --filter @erp/web start` -> `ERP_REQUIRE_FULL_APP=1 pnpm exec vitest run --config tests/e2e/vitest.config.ts`:

| Check | Result |
|---|---|
| Live E2E (`ERP_REQUIRE_FULL_APP=1`) | **84/84 files, 407/407 tests, 0 skipped, 0 failed** |
| Typecheck | 0 errors |
| `@erp/shared` / `@erp/api` / `@erp/web` unit tests | 25 / 288 / 99 |
| Compliance (`compliance/`) | 24 |
| Post-run ledger invariants | balanced JEs, contra mirrors, single reversal per original, sum of stock ledger = balances, paid = allocations, trial balance balanced, no duplicate document numbers |
| GL Inventory vs stock value | equal (1,076,023.0000) |

E2E infra note: global setup logs in once per seeded user and publishes access tokens; `ErpApiClient.loginCached` reuses them so the suite runs under production-default throttles. The real `login()` is kept for auth-behaviour tests.
