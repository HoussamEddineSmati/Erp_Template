# E2E Test Suite Ready

## Test Runner
- **Full Suite Command (Hybrid — offline-safe when unbuilt/offline)**:
  ```powershell
  pnpm exec vitest run --config tests/e2e/vitest.config.ts
  ```
- **Strict Full-App Gate Command (M7 Final Milestone — zero skips allowed; requires live API, Web, and PostgreSQL)**:
  ```powershell
  $env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
  ```
- **Targeted Compliance Command**:
  ```powershell
  pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/
  ```
- **Strict M1 Gate Command**:
  ```powershell
  $env:ERP_REQUIRE_M1="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/01 compliance/03 compliance/04 tier1-core/f03 tier1-core/f04 tier1-core/f06 tier2-core/f03 tier2-core/f04 tier2-core/f06
  ```
- **Expected**: All tests pass with exit code `0` (`0` failed; under `ERP_REQUIRE_FULL_APP=1` with live API/Web/DB, `0` skipped and `407` passed across `84` files).
- **Verification (2026-12-04, after M7 Tier 5)**:
  - `ERP_REQUIRE_FULL_APP=1` on a fresh seeded + hardened DB with live API/Web (default throttles): exit `0`, **`84` files / `407` tests passed, `0` skipped, `0` failed**.
  - `pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/`: exit `0` (`5` files, `24` tests).
  - Unit/static baselines: typecheck `0`; `@erp/shared` `25`; `@erp/api` `288`; `@erp/web` `99`.
  - Without live servers the same suite runs the static/contract tests and skips the live ones; under `ERP_REQUIRE_FULL_APP=1` nothing may skip (offline it fails loudly).

## Coverage Summary
| Tier | Files | Count | Floor | Description |
|---|---:|---:|---:|---|
| Compliance (`compliance/`) | 5 | 24 | >= 15 | R5 privacy/no-Google, logical Tailwind RTL, Drizzle `NUMERIC(19,4)`/`(19,6)` precision, 5 architecture docs, 60/40 dependency boundaries |
| 1. Feature Coverage (`tier1-core/`, `tier1-domains/`) | 22 | 132 | >= 125 (`5 * 25`) | Category-Partition happy-path tests across `F1`–`F25` (`62` core + `70` domains) |
| 2. Boundary & Corner (`tier2-core/`, `tier2-domains/`) | 22 | 132 | >= 125 (`5 * 25`) | BVA, max precision, closed period, group account, missing partner, unbalanced journal, negative stock, double reversal, ScopeGuard rejections (`62` core + `70` domains) |
| 3. Cross-Feature Pairwise (`tier3-pairwise/`) | 10 | 30 | >= 25 (`1 * 25`) | Full O2C, full P2P, multi-branch sequence + transfer, vertical hook + custom fields + posting, EN/AR print + ZATCA QR, IAM + Scope + Audit, FX + GL, UoM + Price List, Attachments + Workflow, Web RTL + Auth |
| 4. Real-World Application (`tier4-scenarios/`) | 14 | 28 | >= 13 (`ceil(25/2)`) | 14 Saudi/MENA SME multi-branch commercial, partial delivery/payment, FX, Trial Balance/contra-reversal, 60/40 vertical extension, MWA progression, approval routing, and RTL print workloads |
| **Tiers 1–4 Subtotal** | **68** | **322** | **>= 288** | Exceeds `11 * N + max(5, ceil(N/2))` (`288`) threshold |
| 5. Tier 5 Hardening (`tier5-hardening/`) | 11 | 61 | — | Adversarial R1/R2/R3 probes (see `M7_TIER5_HARDENING.md`): auth throttling/lockout/enumeration, adjustment GL, FX settlement, ledger ownership of reversals, lock order + negative-stock recovery (`pg_stat_database.deadlocks` must not move), MWA reversal, P2P/sales lineage caps, period lock, year rollover, config/manifest hardening |
| **Grand Total** | **84** | **407** | — | **`95` `.ts` files total** (`84` `*.test.ts` + `vitest.config.ts` + `7` helpers incl. `ledger-invariants.ts` and `session-store.ts` + `domain-rtl-scanner.ts` + `_scenario-helpers.ts` + `_r2-ledger-fixtures.ts`) |

## Feature Checklist
| Feature | Tier 1 | Tier 2 | Tier 3 | Tier 4 |
|---------|:------:|:------:|:------:|:------:|
| F1. Architecture Docs (R1) | ✓ (`compliance/04`, 5) | ✓ (`compliance/04`) | ✓ | ✓ |
| F2. Monorepo Root & Tooling (R2/R5) | ✓ (`compliance/01`, 5) | ✓ (`compliance/01`) | ✓ | ✓ |
| F3. `@erp/shared` Money Math | 6 | 6 | ✓ | ✓ |
| F4. `@erp/shared` Lifecycle, RBAC, QR, DTOs, i18n | 5 | 5 | ✓ | ✓ |
| F5. `@erp/database` 7 Drizzle Schemas & Migrations | ✓ (`compliance/03`, 5) | ✓ (`compliance/03`) | ✓ | ✓ |
| F6. `@erp/database` Deterministic Seeders | 6 | 6 | ✓ | ✓ |
| F7. `apps/api` Bootstrap & Common | 5 | 5 | ✓ | ✓ |
| F8. `modules/core/iam` | 5 | 5 | ✓ | ✓ |
| F9. `modules/core/org` | 5 | 5 | ✓ | ✓ |
| F10. `modules/core/sequences` | 5 | 5 | ✓ | ✓ |
| F11. `modules/core/workflow` | 5 | 5 | ✓ | ✓ |
| F12. `modules/core/audit` | 5 | 5 | ✓ | ✓ |
| F13. `modules/core/custom-fields` | 5 | 5 | ✓ | ✓ |
| F14. `modules/core/attachments` & `notifications` | 5 | 5 | ✓ | ✓ |
| F15. `modules/core/printing` | 5 | 5 | ✓ | ✓ |
| F16. `modules/domains/master-data` | 7 | 7 | ✓ | ✓ |
| F17. `modules/domains/inventory` | 7 | 7 | ✓ | ✓ |
| F18. `modules/domains/accounting` | 7 | 7 | ✓ | ✓ |
| F19. `modules/domains/sales` (O2C) | 7 | 7 | ✓ | ✓ |
| F20. `modules/domains/purchasing` (P2P) | 7 | 7 | ✓ | ✓ |
| F21. `modules/domains/treasury` | 7 | 7 | ✓ | ✓ |
| F22. `modules/verticals` (60/40 Extension Slot) | 7 | 7 | ✓ | ✓ |
| F23. `apps/web` Shell, RTL & Compliance | 7 | 7 | ✓ | ✓ |
| F24. `apps/web` Reusable ERP UI Kit | 7 | 7 | ✓ | ✓ |
| F25. `apps/web` Feature Pages | 7 | 7 | ✓ | ✓ |

## Integration Notes for M7 (Final Milestone)
1. **Live Services Required**: Under `ERP_REQUIRE_FULL_APP=1`, tests expect PostgreSQL (`DATABASE_URL`), NestJS API (`ERP_API_URL`, default `http://127.0.0.1:4000`), and Next.js Web (`ERP_WEB_URL`, default `http://127.0.0.1:3000`) to be running and seeded.
2. **RBAC Seed Alignment Note (resolved in M4)**: the seed grants `FINANCE_MANAGER` `purchasing:order:read` and `purchasing:order:approve` in addition to `purchasing:bill:*`, aligned with the `PURCHASE_ORDER` approval workflow (`f20-purchasing-p2p.test.ts`, `s01`, `s14` pass live). The seed also includes the 4 `verticals:job_order:*` permissions and the Tier 5 permission `accounting:journal:post_control` (85 permissions total: 81 core + 4 vertical).
3. **M3/M4/M6 Endpoint & Page Alignment**: M3 (`master-data`, `inventory`, `accounting`), M4 (`sales`, `purchasing`, `treasury`, `sample-vertical`), and M6 (`apps/web` feature pages) are all built and merged; the opaque-box suite was authored before them and was reconciled against the real routes/pages in M7 part 1 (live run after Tier 5: 84/84 files, 407/407 tests, 0 skipped, 0 failed).

## M7 Live Run (verified 2026-12-04: 84/84 files, 407/407 tests, 0 skipped)

The full live suite MUST run on a **fresh database** (the tests mutate seed data), then be seeded and **hardened**.

```powershell
# 1. Fresh DB (drops all data): remove container + volume, then bring services up
docker compose down
docker rm -f erp_postgres 2>$null
docker volume rm erp_template_erp_pg_data 2>$null
docker compose up -d                                   # postgres:16 + redis:7 (redis is reserved, unused by the API)

# 2. Schema + seed + hardening. Use push, NOT db:migrate (0001 is only the partial unique index
#    uq_stock_ledger_reversal_of_entry, which the schema also declares, so push creates it).
#    Never mix push and migrate on one database. db:harden installs the append-only triggers and
#    backfills credited_amount; run it after EVERY db:push (idempotent).
pnpm --filter @erp/database db:push --force
pnpm --filter @erp/database db:seed                    # idempotent (permissions 85 = 81 core + 4 vertical)
pnpm --filter @erp/database db:harden

# 3. Build and start the apps (separate terminals).
#    Do NOT export NODE_ENV for the build: `next build` fails with NODE_ENV=development.
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm build
pnpm --filter @erp/api start:dev-local                 # http://127.0.0.1:4000  (health: /api/v1/health); forces NODE_ENV=development so the .env dev placeholder secrets are accepted
# (`pnpm --filter @erp/api start` forces NODE_ENV=production and refuses the .env.example placeholder secrets.)
pnpm --filter @erp/web start                           # http://127.0.0.1:3000  (e.g. /en/login)

# 4. Strict full-app gate. Leave the THROTTLE_* variables UNSET: the suite must pass under production-default rate limits.
$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
```

`ERP_API_URL`, `ERP_WEB_URL` and the admin credentials (`admin@erp.local`, password per the seed) default correctly; no extra env is needed when the stack uses default ports. `DATABASE_URL` must be set (it is also required by the API, `db:harden` and the DB-backed tests).

**Session reuse:** `global-setup` logs in once per seeded user and `ErpApiClient.loginCached` reuses those sessions (access tokens only; refresh tokens are never shared), so the ~150 incidental setup logins do not trip the login throttle/lockout. The real `login()` is kept for auth-behaviour tests. The suite still needs a freshly seeded DB per run.

**Post-run invariants** (`tests/e2e/helpers/ledger-invariants.ts`, also checkable manually): journal entries balanced, each contra mirrors its original, at most one reversal per original, sum of `stock_ledger_entries` = `stock_balances`, `paid_amount` = sum of allocations, trial balance balanced, no duplicate document numbers; GL Inventory equals stock value (1,076,023.0000 in the final run).

### Port conflict (native PostgreSQL 5432 / Redis 6379 on the host)
If a native PostgreSQL (5432) or Redis (6379) is running, the docker port collides and the API/seed fail with `28P01 auth_failed` (the host service answers instead of the container). `docker-compose.yml` publishes the host ports (bound to `127.0.0.1`) from `POSTGRES_PORT` / `REDIS_PORT` (defaults `5432` / `6379`; MinIO: `MINIO_API_PORT` / `MINIO_CONSOLE_PORT`, defaults `9000` / `9001`). No override file is needed: set the variables (in `.env` or the shell) and make `DATABASE_URL` / `REDIS_URL` use the same port:

```powershell
$env:POSTGRES_PORT="5433"                              # or POSTGRES_PORT=5433 in .env
$env:DATABASE_URL="postgresql://erp:erp_dev_password@127.0.0.1:5433/erp_db"
docker compose up -d
```

Set `DATABASE_URL` in the same shell before `db:push`, `db:seed`, `db:harden`, starting `@erp/api` and running vitest (env vars override `.env`). Use `REDIS_PORT` + `REDIS_URL` the same way if Redis collides.

### Year-consuming tests on a used DB
`f18-accounting` (random far-future EUR/SAR rate date) and `s11*` (free year in `[2030, 2100]`) are self-isolating, but `tier1-core/f09` (from 2040 up), `tier3-pairwise/07` (from 2096 down) and tier 2 `f09` (2110-2199) each consume a far-future fiscal year per run, so repeated runs on one DB eat into S11's pool. A fresh DB remains the required baseline for the full gate.
