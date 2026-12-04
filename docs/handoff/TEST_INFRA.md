# Test Infrastructure & Strategy (`TEST_INFRA.md`)

## 1. Overview & Opaque-Box Hybrid Execution Model
The E2E verification suite (`tests/e2e/`) validates the **Reusable 60% ERP System Baseline** using an opaque-box, 4-tier + compliance testing architecture built on **Vitest**.

- **Opaque-Box Discipline**: Tests interact with the system through public package contracts (`@erp/shared`, `@erp/database`), HTTP/JSON endpoints (`ERP_API_URL`, `ERP_WEB_URL`), PostgreSQL (`DATABASE_URL`), and static filesystem inspection (`apps/`, `packages/`, `docs/`, root configs). Tests never import NestJS `@Injectable()` services directly or bypass HTTP/auth boundaries.
- **Hybrid Execution & Zero Fake Assertions**:
  - **Static & Contract Suites** (`compliance/*`, `F3`, `F4`, `F6`): Execute deterministically against workspace artifacts on disk (`docs/architecture/`, root configs, `packages/shared`, `packages/database`) without requiring live daemons.
  - **Live HTTP/DB Suites** (`F7`–`F25`, Tier 3, Tier 4): `tests/e2e/helpers/global-setup.ts` probes `ERP_API_URL`, `ERP_WEB_URL`, and `DATABASE_URL` once before Vitest collection and populates `process.env.__ERP_API_LIVE`, `__ERP_WEB_LIVE`, and `__ERP_DB_LIVE` so `tests/e2e/helpers/env.ts` exposes 100% synchronous `describe.skipIf(...)` gates.
  - **Strict Mode Gates**: Setting `ERP_REQUIRE_M1=1` forces all M1 compliance/shared/database checks to execute and fail loudly if missing. Setting `ERP_REQUIRE_FULL_APP=1` forces all M1, live API, live DB, and live Web tests to execute and fail loudly if any service is offline or unbuilt.
  - **Zero Tautological Assertions**: Placeholder assertions (`expect(true).toBe(true)`) are strictly prohibited across `tests/e2e/`.

---

## 2. Runner & Commands

### Primary Runner Command
Run from the repository root:
```powershell
pnpm exec vitest run --config tests/e2e/vitest.config.ts
```

### Targeted Suite Commands
```powershell
# Compliance checks (R1, R2, R5, Drizzle precision, 60/40 boundaries, RTL CSS)
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/

# Tier 1 & Tier 2 Core / Shared / Platform suites (E2E-M1)
pnpm exec vitest run --config tests/e2e/vitest.config.ts tier1-core/ tier2-core/

# Strict M1 verification gate (fails loudly if M1 deliverables are missing)
$env:ERP_REQUIRE_M1="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/01 compliance/03 compliance/04 tier1-core/f03 tier1-core/f04 tier1-core/f06 tier2-core/f03 tier2-core/f04 tier2-core/f06

# Strict Full-App gate (E2E-M4 / M7 final verification)
$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
```

### Environment Variables
| Variable | Default | Purpose |
|---|---|---|
| `ERP_API_URL` | `http://127.0.0.1:4000` | Base URL for NestJS 11 API (`apps/api`) |
| `ERP_WEB_URL` | `http://127.0.0.1:3000` | Base URL for Next.js 15 frontend (`apps/web`) |
| `DATABASE_URL` | `postgresql://erp:erp_dev_password@127.0.0.1:5432/erp_db` | PostgreSQL 16 connection string for live DB & seed verification |
| `ERP_REQUIRE_M1` | `0` (`1` = strict) | Fail loudly if `docs/architecture/`, root configs, `@erp/shared`, or `@erp/database` are missing |
| `ERP_REQUIRE_FULL_APP` | `0` (`1` = strict) | Fail loudly if M1, API, DB, or Web app is offline/missing (zero skipping allowed) |
| `NEXT_TELEMETRY_DISABLED` | `1` | R5 compliance: disables Next.js telemetry |
| `THROTTLE_*` (API) | unset | Leave unset for the gate: the suite must pass under the API's production-default rate limits (setup logins are cached, see section 4) |
| `__ERP_E2E_SESSION_FILE` | set by `global-setup` | Internal: path of the shared setup-session file read by `ErpApiClient.loginCached()` |

---

## 3. Directory Layout & Milestone Ownership

```text
tests/e2e/                         # 95 .ts files total (84 *.test.ts + 11 config/helper/fixture files)
├── vitest.config.ts               # E2E-M1 (1 .ts): dynamic TS/dist alias resolution, globalSetup, forks pool
├── helpers/                       # E2E-M1 (5 .ts) + Tier 5 (2 .ts): shared opaque-box harness
│   ├── global-setup.ts            # Async HTTP/TCP/PG probes -> __ERP_API_LIVE / __ERP_DB_LIVE / __ERP_WEB_LIVE
│   ├── env.ts                     # Sync readiness checks, strict gates, loadPgModule(), dynamic @erp/* loaders
│   ├── api-client.ts              # Fetch-based opaque-box HTTP client (JWT, refresh, X-Company-Id, X-Branch-Id, Accept-Language)
│   ├── workspace-inspector.ts     # Read-only FS/AST/regex compliance, schema precision, RTL, 60/40 boundary scanner
│   ├── fixtures.ts                # Deterministic bilingual EN/AR Saudi/MENA test fixtures (VAT 15%, FX, TLV QR, CoA)
│   ├── session-store.ts           # Tier 5: shared short-lived setup sessions (access tokens only) published by global-setup
│   └── ledger-invariants.ts       # Tier 5: post-run ledger invariant queries (balanced JEs, contra mirrors, stock = balances, ...)
├── compliance/                    # E2E-M1 (5 .ts / 5 test files, 24 tests): R1, R2, R5, precision, RTL, 60/40 suites
│   ├── 01-r5-privacy-no-google.test.ts
│   ├── 02-rtl-logical-tailwind.test.ts
│   ├── 03-drizzle-schema-precision.test.ts
│   ├── 04-architecture-docs.test.ts
│   └── 05-60-40-dependency-boundary.test.ts
├── tier1-core/                    # E2E-M1 (12 .ts / 12 test files, 62 tests): Happy-path Category-Partition (F3, F4, F6, F7–F15)
├── tier2-core/                    # E2E-M1 (12 .ts / 12 test files, 62 tests): BVA / corner / rejection (F3, F4, F6, F7–F15)
├── tier1-domains/                 # E2E-M2 (10 .ts / 10 test files, 70 tests): Happy-path suites (F16–F25)
├── tier2-domains/                 # E2E-M2 (11 .ts / 10 test files + domain-rtl-scanner.ts, 70 tests): BVA / rejection (F16–F25)
│   └── domain-rtl-scanner.ts      # Shared domain/UI RTL & print scanner helper
├── tier3-pairwise/                # E2E-M3 (10 .ts / 10 test files, 30 tests): Cross-feature pairwise integration suites
├── tier4-scenarios/               # E2E-M3 (15 .ts / 14 test files + _scenario-helpers.ts, 28 tests): End-to-end SME workloads
│   └── _scenario-helpers.ts       # Shared live scenario, DB, and multi-branch context helpers
└── tier5-hardening/               # M7 Tier 5 (12 .ts / 11 test files + _r2-ledger-fixtures.ts, 61 tests): adversarial R1 security / R2 ledger / R3 integrity probes
    └── _r2-ledger-fixtures.ts     # Shared ledger fixtures for the R2 probes
```

| Milestone | Scope | Owned Deliverables | Status |
|---|---|---|---|
| **E2E-M1** | Harness, Compliance & Core/Shared E2E (`F1`–`F15`) | `vitest.config.ts` + `5` helpers, `29` test files / `148` tests (`5` compliance [`24`], `12` tier1-core [`62`], `12` tier2-core [`62`]) | DONE |
| **E2E-M2** | Domains, Verticals & Web RTL E2E (`F16`–`F25`) | `20` test files + `domain-rtl-scanner.ts` / `140` tests (`10` tier1-domains [`70`], `10` tier2-domains [`70`]) | DONE |
| **E2E-M3** | Cross-Feature Pairwise & Real-World Workloads | `24` test files + `_scenario-helpers.ts` / `58` tests (`10` tier3-pairwise [`30`], `14` tier4-scenarios [`28`]) | DONE |
| **E2E-M4** | Full-Suite Integration, `pg` Resolution, M2 Alignment & Count Audit | Full-suite integration, `pg` resolution & M2 contract alignment, exact count audit (pre-Tier 5 snapshot): `73` test files / `81` `.ts` files / `345` total tests; `TEST_READY.md` published by `e2e_orch` after Gate PASS | DONE |
| **M7 Tier 5** | Adversarial hardening probes | `tier5-hardening/` `11` test files / `61` tests + `session-store.ts` + `ledger-invariants.ts`; final live gate: `84` files / `407` tests, `0` skipped | DONE |

---

## 4. Shared Helper Contracts

1. **`tests/e2e/helpers/global-setup.ts`**:
   - Probes `${ERP_API_URL}/health` (fallback `/api/health`, `/api/v1/health`), `${ERP_WEB_URL}/en`, and `DATABASE_URL` (fast TCP check via `node:net` before `pg` `SELECT 1`).
   - Writes `'1'` or `'0'` to `process.env.__ERP_API_LIVE`, `process.env.__ERP_WEB_LIVE`, and `process.env.__ERP_DB_LIVE`.
2. **`tests/e2e/helpers/env.ts`**:
   - Path & URL constants: `TESTS_E2E_DIR`, `REPO_ROOT`, `ERP_API_URL`, `ERP_WEB_URL`, `DATABASE_URL`, `REQUIRE_M1`, `REQUIRE_FULL_APP`.
   - Synchronous workspace predicates: `hasRootConfigs()`, `hasDocsArchitecture()`, `hasSharedPackage()`, `hasDatabasePackage()`, `hasApiApp()`, `hasWebApp()`, `hasAnyWorkspaceArtifact()`, `isWorkspaceReady()`.
   - Synchronous live predicates: `isApiLive()`, `isDbLive()`, `isWebLive()`, `shouldRunLiveApi()`, `shouldRunLiveDb()`, `shouldRunLiveWeb()`.
   - Safe dynamic loaders: `loadSharedModule(subpath?)`, `loadDatabaseModule(subpath?)`, and `loadPgModule()` (resolves `pg` from `packages/database/package.json` via `createRequire` with hoisted `import('pg')` fallback) — never fail Vitest collection when `packages/*` are not yet created or `pg` is scoped to `@erp/database`.
3. **`tests/e2e/helpers/api-client.ts`**:
   - `ErpApiClient`: wraps Node 24 native `fetch`, manages `accessToken`/`refreshToken`, injects `Authorization`, `X-Company-Id`, `X-Branch-Id`, `Accept-Language`, parses JSON/text safely without throwing on 4xx/5xx, supports `login()` (real endpoint call, kept for auth-behaviour tests), `loginCached()` (reuses the setup session published by `global-setup` via `session-store.ts`, so incidental setup logins do not hit the login throttle/lockout), `refresh()`, `probePrefix()`, `assertStatus()`, and `assertErrorEnvelope()`.
4. **`tests/e2e/helpers/workspace-inspector.ts`**:
   - Read-only walker ignoring `node_modules`, `.next`, `dist`, `.git`, `coverage`, and `tests/e2e`.
   - Inspectors: `findPrivacyAndGoogleViolations()`, `checkTelemetryDisabled()`, `inspectDrizzleNumericPrecision()`, `inspectRtlLogicalTailwind()`, `inspectArchitectureBoundaries()`.
5. **`tests/e2e/helpers/fixtures.ts`**:
   - Deterministic Saudi/MENA bilingual EN/AR builders (`FIXTURE_COMPANY`, `FIXTURE_BRANCHES`, `FIXTURE_PARTNERS`, `FIXTURE_ITEMS`, `FIXTURE_MONEY_CASES`, `FIXTURE_QR_CASES`, `FIXTURE_JOURNAL_TEMPLATES`, `runTag()`).

---

## 5. Four-Tier Methodology & Minimum Coverage Matrix (`N = 25` Features)

Per `e2e_orch/SCOPE.md`, with **`N = 25` features (`F1`–`F25`)**, the required minimum test floor is:
- **Formula**: `>= 11 * N + max(5, ceil(N / 2))` = `11 * 25 + 13` = **`288` Tier 1–4 tests** (plus Compliance suite).

| Tier | Methodology | Minimum Required | Actual Delivered |
|---|---|---|---|
| **Compliance** | Static/AST/Policy Compliance (R1, R2, R5, Schema Precision, RTL CSS, 60/40 Boundary) | `>= 15` assertions across 5 files | `24` (`5` files, E2E-M1) |
| **Tier 1** | **Category-Partition** (Happy-path per feature, `>= 5` per feature area) | `>= 5 * N = 125` | `132` (`22` files: `62` core in E2E-M1 + `70` domains [`7` each for `F16`–`F25`] in E2E-M2) |
| **Tier 2** | **Boundary Value Analysis (BVA)** & Rejection (edges, precision, auth/scope/ledger violations, `>= 5` per feature) | `>= 5 * N = 125` | `132` (`22` files: `62` core in E2E-M1 + `70` domains [`7` each for `F16`–`F25`] in E2E-M2) |
| **Tier 3** | **Pairwise** cross-feature integration combinations | `>= 1 * N = 25` | `30` (`10` files, E2E-M3) |
| **Tier 4** | **Real-World Workloads** (multi-branch SME, partial O2C/P2P, FX, Trial Balance, vertical hooks) | `>= max(5, ceil(N/2)) = 13` | `28` (`14` files, E2E-M3) |
| **Total (Tiers 1–4)** | **Combined Opaque-Box Floor** | **`>= 288`** (+ Compliance) | **`322`** (`68` test files) — **Grand Total = `407`** with Compliance (`24`) and Tier 5 (`61`) (`84` test files / `95` `.ts` files) |

### Complete Feature-to-Test Mapping (`F1`–`F25`)

| Feature | Description | Compliance | Tier 1 (Happy) | Tier 2 (BVA/Reject) | Tier 3 & 4 | Owner |
|---|---|---|---|---|---|---|
| **F1** | Architecture Docs (`docs/architecture/01..05`) | `compliance/04-architecture-docs.test.ts` (`5`) | Covered via `compliance/04` | Covered via `compliance/04` | Cross-ref in Tier 3/4 | E2E-M1 |
| **F2** | Monorepo Root & Tooling (`R2`, `R5`) | `compliance/01-r5-privacy-no-google.test.ts` (`5`) | Covered via `compliance/01` | Covered via `compliance/01` | Env/Telemetry in Tier 3/4 | E2E-M1 |
| **F3** | `@erp/shared` Money Math (`decimal.js`) | — | `tier1-core/f03` (`6`) | `tier2-core/f03` (`6`) | O2C/P2P/FX math | E2E-M1 |
| **F4** | `@erp/shared` Lifecycle, RBAC, QR, DTOs, i18n | — | `tier1-core/f04` (`5`) | `tier2-core/f04` (`5`) | Workflow + QR + RTL | E2E-M1 |
| **F5** | `@erp/database` 7 Drizzle Schemas & Migrations | `compliance/03-drizzle-schema-precision.test.ts` (`5`) | Covered via `compliance/03` | Covered via `compliance/03` | DB persistence in Tier 3/4 | E2E-M1 |
| **F6** | `@erp/database` Deterministic Seeders | — | `tier1-core/f06` (`6`) | `tier2-core/f06` (`6`) | Seeded multi-branch | E2E-M1 |
| **F7** | `apps/api` Bootstrap & Common | `compliance/05-60-40-dependency-boundary.test.ts` (`4`) | `tier1-core/f07` (`5`) | `tier2-core/f07` (`5`) | All API suites | E2E-M1 |
| **F8** | `modules/core/iam` (JWT, Refresh, ScopeGuard) | `compliance/01-r5-privacy-no-google.test.ts` | `tier1-core/f08` (`5`) | `tier2-core/f08` (`5`) | Scope + Workflow | E2E-M1 |
| **F9** | `modules/core/org` (Company, Branch, Fiscal) | — | `tier1-core/f09` (`5`) | `tier2-core/f09` (`5`) | Multi-branch + Posting | E2E-M1 |
| **F10** | `modules/core/sequences` (`FOR UPDATE`) | — | `tier1-core/f10` (`5`) | `tier2-core/f10` (`5`) | Branch sequence + O2C | E2E-M1 |
| **F11** | `modules/core/workflow` (Approvals & Hooks) | — | `tier1-core/f11` (`5`) | `tier2-core/f11` (`5`) | Vertical hook + Post | E2E-M1 |
| **F12** | `modules/core/audit` (Immutable Log) | — | `tier1-core/f12` (`5`) | `tier2-core/f12` (`5`) | Audit + Posting/Rev | E2E-M1 |
| **F13** | `modules/core/custom-fields` (`custom_data`) | — | `tier1-core/f13` (`5`) | `tier2-core/f13` (`5`) | Custom fields + Vertical | E2E-M1 |
| **F14** | `modules/core/attachments` & `notifications` | `compliance/01-r5-privacy-no-google.test.ts` | `tier1-core/f14` (`5`) | `tier2-core/f14` (`5`) | Doc attach + Notify | E2E-M1 |
| **F15** | `modules/core/printing` (Bilingual LTR/RTL + QR) | `compliance/02-rtl-logical-tailwind.test.ts` (`4`) | `tier1-core/f15` (`5`) | `tier2-core/f15` (`5`) | Invoice + QR + Print | E2E-M1 |
| **F16** | `modules/domains/master-data` | — | `tier1-domains/f16` (`7`) | `tier2-domains/f16` (`7`) | UoM + O2C/P2P | E2E-M2 |
| **F17** | `modules/domains/inventory` (`StockLedgerService`) | — | `tier1-domains/f17` (`7`) | `tier2-domains/f17` (`7`) | GRN + MWA + Transfer | E2E-M2 |
| **F18** | `modules/domains/accounting` (`PostingEngineService`) | — | `tier1-domains/f18` (`7`) | `tier2-domains/f18` (`7`) | Trial Balance + FX | E2E-M2 |
| **F19** | `modules/domains/sales` (O2C) | — | `tier1-domains/f19` (`7`) | `tier2-domains/f19` (`7`) | Full O2C + Reversal | E2E-M2 |
| **F20** | `modules/domains/purchasing` (P2P) | — | `tier1-domains/f20` (`7`) | `tier2-domains/f20` (`7`) | Full P2P + MWA | E2E-M2 |
| **F21** | `modules/domains/treasury` (Payments) | — | `tier1-domains/f21` (`7`) | `tier2-domains/f21` (`7`) | Partial/Over Alloc | E2E-M2 |
| **F22** | `modules/verticals` (60/40 Extension Slot) | `compliance/05-60-40-dependency-boundary.test.ts` | `tier1-domains/f22` (`7`) | `tier2-domains/f22` (`7`) | Hook + Custom + Post | E2E-M2 |
| **F23** | `apps/web` Shell, RTL & Compliance | `compliance/02-rtl-logical-tailwind.test.ts` | `tier1-domains/f23` (`7`) | `tier2-domains/f23` (`7`) | Bilingual `/en` `/ar` | E2E-M2 |
| **F24** | `apps/web` Reusable ERP UI Kit | `compliance/02-rtl-logical-tailwind.test.ts` | `tier1-domains/f24` (`7`) | `tier2-domains/f24` (`7`) | Print template + QR | E2E-M2 |
| **F25** | `apps/web` Feature Pages | — | `tier1-domains/f25` (`7`) | `tier2-domains/f25` (`7`) | Full UI navigation | E2E-M2 |

---

## 6. Integrity & `TEST_READY.md` Gate Rules
1. **Zero Modification Rule**: E2E tests must never modify `docs/`, `packages/`, `apps/`, or root configs (`package.json`, `pnpm-workspace.yaml`, `turbo.json`, etc.).
2. **Test Independence**: Every live API/DB test generates collision-free identifiers via `runTag()` and never relies on execution order across files.
3. **`TEST_READY.md` Preconditions (E2E-M4)**:
   - All 5 Compliance suites + Tiers 1–4 implemented (`>= 288` Tier 1–4 tests).
   - Zero `expect(true).toBe(true)` or placeholder assertions.
   - `ERP_REQUIRE_FULL_APP=1` executes 100% of tests against live workspace/API/DB with 0 skips and exit code 0.
