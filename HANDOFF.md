# ERP Template — Session Hand-off

**Paused:** 2026-12-03 05:23 UTC (08:23 +03:00)
**Why:** Milestones **M3** (all 5 Challenger fixes + re-verification) and **M4 (`M4.1`–`M4.4`: Sales, Purchasing, Treasury, Verticals & M4 verification gate)** are complete and verified. Paused cleanly before **M6** per user request.
**Workspace:** `f:\Freelance\ERP_Systems` (not a git repo yet; see "Before you resume" below)

---

## 1. Where things stand

| # | Milestone | Scope | Status |
|---|-----------|-------|--------|
| M1 | Docs & Monorepo Foundation | `docs/architecture/01..05`, root configs, `@erp/shared`, `@erp/database` (7 schemas + migration `0001` + seed) | ✅ DONE (gate passed) |
| M2 | `apps/api` Platform Core | `iam`, `org`, `sequences`, `workflow`, `audit`, `custom-fields`, `attachments`, `notifications`, `printing` (45 routes) | ✅ DONE (gate passed) |
| M3 | `apps/api` Master Data, Inventory & Accounting | `domains/master-data`, `domains/inventory` (`StockLedgerService`), `domains/accounting` (`PostingEngineService`, TB, GL) + all 5 M3 Challenger fixes | ✅ DONE (gate passed) |
| M4 | `apps/api` Commercial, Treasury & Verticals | `M4.1` Sales (`F19`) + shared prereqs, `M4.2` Purchasing (`F20`), `M4.3` Treasury (`F21`), `M4.4` Verticals (`F22`) | ✅ DONE (gate passed) |
| M5 | `apps/web` Shell, RTL & UI Kit | `/en` + `/ar`, logical Tailwind, local fonts, 7 ERP UI Kit components + `InvoicePrintTemplate` (20/20 tests) | ✅ DONE (gate passed) |
| E2E | E2E Test Suite | `tests/e2e/**` with 73 files / 345 tests (Compliance + Tiers 1–4), `TEST_READY.md` | ✅ DONE (gate passed) |
| **M6** | **`apps/web` Feature Pages (`F25`)** | Login, Dashboard, Org, Master Data, Inventory, Sales (+ Print QR), Purchasing, Treasury, Accounting, Admin | ⏳ **NEXT** (only `app/[locale]/page.tsx` exists) |
| **M7** | **Final Pass (`F27`)** | Docker `db:push` + `db:seed`, live API+Web E2E `ERP_REQUIRE_FULL_APP=1` (345/345), build/typecheck, compliance, Tier 5 hardening | ⏳ **PLANNED** |

Dependency order: **M6 → M7** (M1, M2, M3, M4, M5, and the E2E suite are all DONE).

---

## 2. Implemented M4 API Contracts & Seed Updates (for M6 & M7)

Global API prefix in `apps/api/src/main.ts` is `/api/v1` (Swagger at `/api/docs`). Standard endpoints return `{ data }`; HTML print endpoints return `text/html; charset=utf-8`.

### Shared M4 Core/Database Updates
- **`@RequireAnyPermission(...)`** (`apps/api/src/common/decorators/require-permissions.decorator.ts`, `permissions.guard.ts`): OR permission semantics alongside `@RequirePermissions(...)`.
- **`CustomFieldsService.validateCustomData(..., { allowUnknownKeys?: boolean })`** (`apps/api/src/modules/core/custom-fields/custom-fields.service.ts`): default `false` (closed-world); domain/vertical documents pass `{ allowUnknownKeys: true }` while still enforcing registered `isRequired`/type/range/regex/`SELECT` definitions.
- **`SequenceService.ensureSequence(txOrDb, input)` & `JOB_ORDER -> 'JOB'` alias** (`apps/api/src/modules/core/sequences/sequences.service.ts`): idempotent sequence creation (`onConflictDoNothing`), preserving strict `404` on `nextValue` when unseeded.
- **`@erp/database` re-exports** (`packages/database/src/index.ts`): re-exports `drizzle-orm/pg-core` builders so verticals compile without adding vertical tables into `packages/database/src/schema/`.
- **`packages/database/src/seed.ts`**:
  - `FINANCE_MANAGER` role now includes `'purchasing:order:read'` and `'purchasing:order:approve'` (aligned with `PURCHASE_ORDER` approval workflow).
  - `seqDocTypes` now includes `'JOB'` for both `RYD` and `JED` branches.

### M4 Endpoints Implemented (`apps/api/src/modules/domains/commercial-domains.module.ts` & `verticals/verticals.module.ts`)
1. **Sales (`F19` — `apps/api/src/modules/domains/sales/sales.controller.ts`, `@Controller('sales')`)**:
   - `GET /api/v1/sales/documents`, `GET /api/v1/sales/documents/:id`, `POST /api/v1/sales/documents`, `PATCH /api/v1/sales/documents/:id`
   - `POST /api/v1/sales/documents/:id/{submit,approve,reject,post,reverse}` (accepts omitted/`{}` bodies)
   - `GET /api/v1/sales/documents/:id/print?locale=en|ar` (renders HTML + UTF-8 ZATCA TLV QR via `PrintingService`; `GET /api/v1/printing/sales-invoices/:id` also remains active)
   - Supports `QUOTATION` (`SQ`), `ORDER` (`SO`), `DELIVERY` (`DN`), `INVOICE` (`SINV`), `CREDIT_NOTE` (`SCN`); skips duplicate stock deduction on `INVOICE` linked to a `POSTED` `DELIVERY` or when `warehouseId === null`; reconciles 6dp FX rounding drift; blocks reversal if `paidAmount > 0` (`409`).
2. **Purchasing (`F20` — `apps/api/src/modules/domains/purchasing/purchasing.controller.ts`, `@Controller('purchasing')`)**:
   - `GET /api/v1/purchasing/documents`, `GET /api/v1/purchasing/documents/:id`, `POST /api/v1/purchasing/documents`, `PATCH /api/v1/purchasing/documents/:id`
   - `POST /api/v1/purchasing/documents/:id/{submit,approve,reject,post,reverse}`
   - Supports `ORDER` (`PO`), `RECEIPT` (`GRN`), `BILL` (`BILL`), `DEBIT_NOTE` (`BDN`); `RECEIPT` posts Stock IN + Moving Weighted Average (`MWA`) + `2120 GRNI`; GRN-matched `BILL` clears `2120 GRNI` per `STOCK` line, routes `SERVICE` lines to Expense, and reconciles 6dp FX drift.
3. **Treasury (`F21` — `apps/api/src/modules/domains/treasury/treasury.controller.ts`, `@Controller('treasury')`)**:
   - Bank/Cash Accounts (aliased): `GET|POST /api/v1/treasury/bank-cash-accounts` (and `/accounts`), `GET|PATCH /api/v1/treasury/bank-cash-accounts/:id` (and `/accounts/:id`) with strict `includeInactive` boolean parsing.
   - Payments: `GET /api/v1/treasury/payments`, `GET /api/v1/treasury/payments/:id`, `POST /api/v1/treasury/payments`, `PATCH /api/v1/treasury/payments/:id`, `POST /api/v1/treasury/payments/:id/{submit,approve,reject,post,reverse}` (`PAY` sequence, `PAYMENT_ENTRY` workflow >= `10000.0000` requiring `FINANCE_MANAGER` + comment, `FOR UPDATE` settlement against `INVOICE`/`BILL`).
4. **Verticals (`F22` — `apps/api/src/modules/verticals/sample-vertical/sample-vertical.controller.ts`, `@Controller('verticals/sample/job-orders')`)**:
   - `GET /api/v1/verticals/sample/job-orders`, `GET /api/v1/verticals/sample/job-orders/:id`, `POST /api/v1/verticals/sample/job-orders`, `POST /api/v1/verticals/sample/job-orders/:id/complete`, `POST /api/v1/verticals/sample/job-orders/:id/reverse`
   - Uses `verticals:job_order:{read,create,complete,reverse}`, registers `SALES_INVOICE` workflow hook (`projectRef` / `jobOrderId`), and creates `v_sample_job_orders` / `v_sample_job_parts` idempotently on module init.

---

## 3. Next steps: M6 (`apps/web` Feature Pages) -> M7 (Final Pass)

1. **M6 (`F25`) — `apps/web` Feature Pages**:
   - Implement all pages under `apps/web/src/app/[locale]/` (Login, Dashboard, Org, Master Data, Inventory, Sales Invoices + Print QR, Purchasing, Treasury, Accounting CoA/Journals/TB/GL, and Platform Admin).
   - Reuse `apps/web/src/lib/{api-client.ts,auth.ts,i18n.ts}` and the 7 M5 UI Kit components in `apps/web/src/components/erp/` (`ErpContext`, `ErpShell`, `ErpDataTable`, `DocumentPageShell`, `EditableLinesGrid`, `CustomFieldsSection`, `AuditTimelineDrawer`) + `apps/web/src/components/print/InvoicePrintTemplate.tsx`.
   - Maintain strict RTL parity (`dir="ltr"` / `dir="rtl"`, logical CSS `ms-*`/`me-*`/`ps-*`/`pe-*`/`text-start`/`text-end` only — zero `ml-*`/`mr-*`/`pl-*`/`pr-*`/`text-left`/`text-right`), local fonts only, and `NEXT_TELEMETRY_DISABLED=1`.
2. **M7 (`F27`) — Live DB, Full E2E & Tier 5 Hardening**:
   - Start Docker PostgreSQL 16 + Redis 7 (`docker compose up -d`), run `pnpm --filter @erp/database db:push` (including `migrations/0001_cooing_liz_osborn.sql`), and `pnpm --filter @erp/database db:seed`.
   - Run live `@erp/api` + `@erp/web`, verify 100% pass of `$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts` (`345/345`, `0` skipped), and run Tier 5 white-box adversarial hardening & whole-project integrity audit.

---

## 4. Key reference docs (in the repo)

- [docs/handoff/PROJECT.md](docs/handoff/PROJECT.md): architecture, locked toolchain pins, feature inventory F1–F27, milestones, interface contracts (**read this first**)
- [docs/handoff/TEST_READY.md](docs/handoff/TEST_READY.md) / [docs/handoff/TEST_INFRA.md](docs/handoff/TEST_INFRA.md): how to run the E2E suite and its env flags (`ERP_REQUIRE_M1`, `ERP_REQUIRE_FULL_APP`, …)
- [docs/handoff/M3_CHALLENGER_FINDINGS.md](docs/handoff/M3_CHALLENGER_FINDINGS.md): historical M3 iteration-2 findings (all 5 resolved & verified in M3)
- [apps/api/src/modules/verticals/README.md](apps/api/src/modules/verticals/README.md): 60/40 vertical extension guide
- [docs/architecture/](docs/architecture/): the 5 architecture docs

### Critical toolchain pins (do not upgrade)
`typescript@~5.9.3` (TS 7 breaks `@nestjs/cli`) · `zod@^3.25.76` (not v4) · `tailwindcss@^3.4.19` · `drizzle-orm@^0.45.4` · `next@^15.5.29` · root `.npmrc` `shamefully-hoist=true`.

### Hard rules
- No telemetry: `NEXT_TELEMETRY_DISABLED=1`. No `next/font/google`, no Google APIs/SDKs/CDNs, no analytics.
- Posted journals and stock ledger entries are append-only (`REVERSED` contra-entries on cancellation).
- `modules/core` never imports `domains` or `verticals`. `domains` never imports `verticals`.
- Zero IEEE-754 floating-point math for money/quantities/rates (`decimal.js` via `@erp/shared` only).

---

## 5. Verified current state (freshly executed 2026-12-03)

Executed in `f:\Freelance\ERP_Systems` with `$env:NEXT_TELEMETRY_DISABLED="1"`:

```powershell
cd f:\Freelance\ERP_Systems
$env:NEXT_TELEMETRY_DISABLED="1"
pnpm -r typecheck                                               # exit 0 (4/4 workspace packages)
pnpm --filter @erp/shared test                                  # exit 0 (6 files / 25 tests passed)
pnpm --filter @erp/api test                                     # exit 0 (17 files / 117 tests passed)
pnpm --filter @erp/web test                                     # exit 0 (3 files / 20 tests passed)
pnpm build                                                      # exit 0 (4/4 packages built)
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/  # exit 0 (5 files / 23 tests passed)
```

> Note: Live PostgreSQL 16 (`docker compose up -d`, `db:push`, `db:seed`) and full live HTTP E2E (`ERP_REQUIRE_FULL_APP=1`) remain scheduled for **M7** after **M6** feature pages land.

---

## 6. Before you resume

1. (Recommended) Initialize a local git snapshot before starting M6: `git init && git add -A && git commit -m "Checkpoint: M1-M5 + E2E verified, ready for M6"`
2. To resume with a team, start `/teamwork` with `[skip-interview]` and paste this prompt:

```text
[skip-interview] Resume the ERP template build in f:\Freelance\ERP_Systems from HANDOFF.md.
M1, M2, M3, M4 (sales, purchasing, treasury, verticals), M5 and the E2E track are DONE and verified.
Complete M6 (apps/web feature pages — F25 across Login, Dashboard, Org, Master Data, Inventory, Sales + Print QR, Purchasing, Treasury, Accounting, Admin) and M7 (Docker drizzle-kit push + seed, full live E2E pass under ERP_REQUIRE_FULL_APP=1, compliance, and Tier 5 adversarial hardening — F27), following docs/handoff/PROJECT.md contracts and toolchain pins.
Integrity mode: development. Zero telemetry / no Google services.
```

To resume solo instead, ask the agent to `"continue from HANDOFF.md, starting with M6 (apps/web feature pages)"`.
