# ERP Template — Session Hand-off

**Updated:** 2026-12-04
**Status:** Milestones **M1–M6 and the E2E track are DONE and verified**. **M6** (`apps/web` feature pages, `F25`: 63 pages) landed in commit `830463b` together with the new `GET /api/v1/dashboard/summary` endpoint. **M7 (Final Pass, `F27`) is IN PROGRESS**: part 1 (live Docker DB + full live E2E, `345/345`, 0 skipped) is done and green; **Tier 5 white-box adversarial hardening + the whole-project integrity audit remain.**
**Workspace:** git repository, branch `main`, remote `origin` = `https://github.com/HoussamEddineSmati/Erp_Template.git` (see "Before you resume" below)

---

## 1. Where things stand

| # | Milestone | Scope | Status |
|---|-----------|-------|--------|
| M1 | Docs & Monorepo Foundation | `docs/architecture/01..05`, root configs, `@erp/shared`, `@erp/database` (7 schemas + migration `0001` + seed) | ✅ DONE (gate passed) |
| M2 | `apps/api` Platform Core | `iam`, `org`, `sequences`, `workflow`, `audit`, `custom-fields`, `attachments`, `notifications`, `printing` (45 routes) | ✅ DONE (gate passed) |
| M3 | `apps/api` Master Data, Inventory & Accounting | `domains/master-data`, `domains/inventory` (`StockLedgerService`), `domains/accounting` (`PostingEngineService`, TB, GL) + all 5 M3 Challenger fixes | ✅ DONE (gate passed) |
| M4 | `apps/api` Commercial, Treasury & Verticals | `M4.1` Sales (`F19`) + shared prereqs, `M4.2` Purchasing (`F20`), `M4.3` Treasury (`F21`), `M4.4` Verticals (`F22`) | ✅ DONE (gate passed) |
| M5 | `apps/web` Shell, RTL & UI Kit | `/en` + `/ar`, logical Tailwind, local fonts, 7 ERP UI Kit components + `InvoicePrintTemplate` | ✅ DONE (gate passed) |
| E2E | E2E Test Suite | `tests/e2e/**` with 73 files / 345 tests (Compliance + Tiers 1–4), `TEST_READY.md` | ✅ DONE (gate passed) |
| M6 | `apps/web` Feature Pages (`F25`) | Login, Dashboard, Org, Master Data, Inventory, Sales (+ Print QR), Purchasing, Treasury, Accounting, Platform Admin (63 pages) + new `GET /api/v1/dashboard/summary` | ✅ DONE (commit `830463b`; live-API behaviour verified in M7) |
| **M7** | **Final Pass (`F27`)** | Docker `db:push` + `db:seed`, live API+Web E2E `ERP_REQUIRE_FULL_APP=1` (345/345), build/typecheck, compliance, Tier 5 hardening | ⏳ **IN PROGRESS — live DB + full E2E ✅ (345/345); Tier 5 hardening remaining** |

Dependency order: **M7 is the only remaining milestone** (M1–M6 and the E2E suite are all DONE). M7 part 1 (live DB + full live E2E, 2026-12-04) is documented in "M7 part 1 results" below; only Tier 5 + the integrity audit are left.

### M7 part 1 results (2026-12-04)
- `docker compose up -d` (postgres:16 + redis:7), `pnpm --filter @erp/database db:push --force` (**push, NOT `db:migrate`**: the `0001` migration is only the partial unique index `uq_stock_ledger_reversal_of_entry`, declared in `inventory.schema.ts:133`, so `push` creates it; do not mix push and migrate on one DB), `pnpm --filter @erp/database db:seed` (idempotent; verified over 3 runs: users 3, companies 1, branches 2, roles 7, permissions 84 = 80 core + 4 vertical, sequences 28, accounts 28, items 3, partners 3).
- `pnpm build`, start `@erp/api` (`:4000`, `/api/v1/health`) and `@erp/web` (`:3000`, `/en/login`), then `ERP_REQUIRE_FULL_APP=1 pnpm exec vitest run --config tests/e2e/vitest.config.ts` → **73/73 files, 345/345 tests, 0 skipped, 0 failed**. `ERP_API_URL` / `ERP_WEB_URL` / admin credentials (`admin@erp.local`, see seed) default correctly.
- Unit baselines: shared 25, api 143 (19 files), web 81 (7 files), typecheck 0, build 4/4.
- **Gate requirement:** the full live suite must run on a **FRESH database** (remove the `erp_postgres` container and the `erp_template_erp_pg_data` volume, then `up`, `push`, `seed`). A second run on a used DB fails 2 tests (test-owned fragility, see follow-ups).
- **Port conflict:** a native PostgreSQL (5432) / Redis (6379) on the host collides with the docker ports (seen on this machine → `28P01 auth_failed`). Workaround used: a compose override file mapping postgres to `5433:5432` (`ports: !override`) and `DATABASE_URL=postgresql://erp:erp_dev_password@127.0.0.1:5433/erp_db` exported (env vars override `.env` for API, seed and e2e). Exact commands in `docs/handoff/TEST_READY.md`.
- **Fixes made during M7:** the seed now includes the 4 `verticals:job_order:*` permissions (ADMIN gets them via `*:*:*`); `seedDatabase()` is callable without args (opens/closes its own pool from `DATABASE_URL`); purchasing, sales and treasury-payment document creation call `SequenceService.ensureSequence` for the docDate/paymentDate year before `nextValue`; vertical permission IDs use their own seed UUID group (`10000024`) and role mappings use DB-read permission IDs.

---

## 2. Implemented M4 API Contracts & Seed Updates (consumed by M6 pages; verified live in M7)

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
   - Payments: `GET /api/v1/treasury/payments`, `GET /api/v1/treasury/payments/:id`, `POST /api/v1/treasury/payments`, `PATCH /api/v1/treasury/payments/:id`, `POST /api/v1/treasury/payments/:id/{submit,approve,reject,post,reverse}` (`PAY` sequence, `PAYMENT_ENTRY` workflow >= `10000.0000` requiring `FINANCE_MANAGER` + comment, `FOR UPDATE` settlement against `SALES_INVOICE`/`SUPPLIER_BILL`).
   - Enums (`packages/shared/src/dto/commercial.dto.ts`): `paymentType` = `RECEIPT` | `PAYMENT` (not RECEIVE/PAY); `paymentMethod` = `CASH` | `BANK_TRANSFER` | `CHEQUE` | `CARD`; allocation `targetType` = `SALES_INVOICE` | `SUPPLIER_BILL` (not INVOICE/BILL); account `accountType` = `BANK` | `CASH`. A `RECEIPT` may only allocate to `SALES_INVOICE` (partner must be `CUSTOMER`/`BOTH`); a `PAYMENT` may only allocate to `SUPPLIER_BILL`. Allocations must be unique per `(targetType, targetId)` and their sum must be `<= amount`. Allocation item shape: `{ targetType, targetId, allocatedAmount }`.
4. **Accounting (`F18` — `apps/api/src/modules/domains/accounting/accounting.controller.ts`, `@Controller('accounting')`)**:
   - CoA: `GET /api/v1/accounting/accounts` (alias `/coa`), `GET /accounting/accounts/tree`, `POST /accounting/accounts`, `PATCH /accounting/accounts/:id`; `GET /accounting/currencies`, `GET|POST /accounting/exchange-rates`, `GET|POST /accounting/tax-rates`.
   - Journals: API path is **`/accounting/journals`** (`GET`, `GET /:id`, `POST`, `POST /:id/reverse`); `PATCH`/`DELETE /:id` always return `405` (posted journals are immutable). The **web** URL is `/{locale}/accounting/journal-entries` (do not confuse the two). A manual journal `POST` creates the entry directly as **`POSTED`** (no draft step) and requires both `accounting:journal:create` and `accounting:journal:post`; reversal requires `accounting:journal:reverse`.
   - Reports: `GET /accounting/reports/trial-balance`, `GET /accounting/reports/general-ledger` (`accounting:report:read`).
5. **Dashboard (`apps/api/src/modules/domains/dashboard/`, `@Controller('dashboard')`, added in M6)**: `GET /api/v1/dashboard/summary` — contract in "Implemented M6" below.
6. **Verticals (`F22` — `apps/api/src/modules/verticals/sample-vertical/sample-vertical.controller.ts`, `@Controller('verticals/sample/job-orders')`)**:
   - `GET /api/v1/verticals/sample/job-orders`, `GET /api/v1/verticals/sample/job-orders/:id`, `POST /api/v1/verticals/sample/job-orders`, `POST /api/v1/verticals/sample/job-orders/:id/complete`, `POST /api/v1/verticals/sample/job-orders/:id/reverse`
   - Uses `verticals:job_order:{read,create,complete,reverse}`, registers `SALES_INVOICE` workflow hook (`projectRef` / `jobOrderId`), and creates `v_sample_job_orders` / `v_sample_job_parts` idempotently on module init.

---

## 2A. Implemented M6 (`apps/web` feature pages, `F25` — commit `830463b`)

### Page route map
All pages are client components under `apps/web/src/app/[locale]/(erp)/` (served at `/{en|ar}/...`); login lives at `apps/web/src/app/[locale]/login/`. 63 pages in total (including login/root):

| Area | Routes (relative to `/{locale}`) |
|------|----------------------------------|
| Dashboard | `dashboard` |
| Org | `org/companies`, `org/branches`, `org/fiscal-years` |
| Master Data | `master-data/partners` (+ `[id]`), `master-data/items` (+ `[id]`), `master-data/categories`, `master-data/uoms`, `master-data/price-lists` (+ `[id]`) |
| Inventory | `inventory/warehouses`, `inventory/balances`, `inventory/ledger`, `inventory/adjustments` |
| Sales | `sales/{quotations,orders,deliveries,invoices,credit-notes}` each with list, `new`, `[id]`; plus `sales/invoices/[id]/print` and `sales/credit-notes/[id]/print` (ZATCA QR print) |
| Purchasing | `purchasing/{orders,receipts,bills,debit-notes}` each with list, `new`, `[id]` |
| Treasury | `treasury/accounts`, `treasury/payments` (+ `new`, `[id]`) |
| Accounting | `accounting/accounts` (CoA), `accounting/journal-entries` (+ `new`, `[id]`; backed by API `/accounting/journals`), `accounting/trial-balance`, `accounting/general-ledger` |
| Platform Admin | `platform/users`, `platform/roles`, `platform/workflows`, `platform/sequences`, `platform/custom-fields`, `platform/audit` |

Supporting code: `apps/web/src/lib/{api-client,auth,auth-redirect,nav,documents,use-api-query,use-lookups,resource-configs,...}.ts`, shared page scaffolds in `apps/web/src/components/erp/` (`ResourceCrudPage`, `ResourceDetailPage`, `DocumentListScreen`, `DocumentPageShellView`, `SourceDocumentPicker`, `PrintPageFrame`, ...) and finance/admin helpers in `apps/web/src/features/finance-admin/`.

### Dashboard endpoint contract — `GET /api/v1/dashboard/summary`
(`apps/api/src/modules/domains/dashboard/{dashboard.controller,dashboard.service,dashboard.dto}.ts`; web types in `apps/web/src/lib/dashboard-types.ts`; response wrapped as `{ data }`)

- **Query**: `asOf` (ISO `YYYY-MM-DD`, default today UTC), `branchId` (uuid, optional; must be accessible, otherwise rejected by `assertBranchAccess`).
- **Access**: `@RequireAnyPermission` over any of the sales/purchasing read permissions (`sales:{quotation,order,delivery,invoice}:read`, `purchasing:{order,receipt,bill}:read`), `treasury:{account,payment}:read`, `inventory:{warehouse,ledger}:read`. A caller with none of them gets `403`.
- **Response** `DashboardSummary`: `{ asOf, companyId, branchId | null, baseCurrency, sales, purchasing, treasury, inventory, recentDocuments[] }` (money values are decimal strings).
- **Nullable sections and gating**:
  - `sales` = `null` unless the caller can read at least one sales doc type (`CREDIT_NOTE` follows `sales:invoice:read`). Fields: `draftCount`, `pendingApprovalCount`, `openInvoiceCount`, `receivablesOutstanding`, `postedMonthToDate`. Invoice-derived figures are `0` without `sales:invoice:read`.
  - `purchasing` = `null` unless the caller can read at least one purchasing doc type (`DEBIT_NOTE` follows `purchasing:bill:read`). Fields: `draftCount`, `pendingApprovalCount`, `openBillCount`, `payablesOutstanding`, `postedMonthToDate`. Bill-derived figures are `0` without `purchasing:bill:read`.
  - `treasury` = `null` unless the caller holds `treasury:payment:read` or `treasury:account:read`. `pendingApprovalCount` is `0` without `treasury:payment:read`; `accounts[]` is `[]` without `treasury:account:read`. Each account: `{ id, code, nameEn, nameAr, currencyCode, balance, balanceCurrency }`; **`balance` is `null` unless the caller holds `accounting:report:read`** (GL balance in company base currency; bank accounts sharing one GL account each show the full GL balance).
  - `inventory` = `null` unless the caller holds `inventory:warehouse:read` or `inventory:ledger:read`. `warehouseCount` is `0` without `inventory:warehouse:read`; **`itemsInStockCount` and `stockValue` are `null` without `inventory:ledger:read`**.
  - `recentDocuments` = up to 10 most recently created `SALES` / `PURCHASE` / `PAYMENT` documents the caller may read (`kind`, `id`, `docType`, `docNumber | null`, `status`, `docDate`, `partnerNameEn/Ar | null`, `grandTotal`, `currencyCode`).
- **Semantics**: `asOf` bounds `docDate` / `postingDate` only; `paidAmount` and `status` are current values. Receivables/payables/month-to-date are gross base-currency invoice/bill amounts (credit/debit notes are NOT netted). `BRANCH`/`OWN` data-scope restrictions always apply; a branch equality filter is applied only when `branchId` is supplied.

### Web architecture notes
- **Client auth guard**: `(erp)/layout.tsx` is a client component. The session (`erp.session.v1` in `localStorage`, see `lib/auth.ts`) is read only after mount (never during SSR); no session -> `router.replace(buildLoginHref(...))`; a spinner (`sessionChecking`) is shown until the session is confirmed. `middleware.ts` only handles locale redirects (`/` and non-locale paths -> `/{locale}/...`); it does not guard auth.
- **Session expiry**: `api-client.ts` retries once after a `401` via `/auth/refresh`; a failed refresh or final `401` clears the session and dispatches `SESSION_CLEARED_EVENT` (`erp:session-cleared`). The layout listens to that event and to cross-tab `storage` events (logout/clear in another tab; identity/company change remounts the page tree) and redirects to `/{locale}/login?next=<current path>`.
- **Sanitized `?next=`** (`lib/auth-redirect.ts`): only same-locale paths starting with `/{locale}/` are accepted; absolute URLs, `//`, backslashes, control characters, lengths > 2048 and the login page itself are rejected (open-redirect safe). `buildLoginHref` omits `next` when unsafe.
- **Permission gating**: navigation (`lib/nav.ts`) items carry a permission code and `ErpShell` filters them by `session.user.permissions`; pages/actions are likewise hidden when the permission is missing. This is UI convenience only — the API enforces permissions (`403`).
- **Branch switching**: the shell branch switcher calls `switchActiveBranch`, updates the session scope and remounts page content (`scopeVersion` key) so every query re-runs under the new branch.
- Reuses the M5 UI kit (`ErpShell`, `ErpDataTable`, `DocumentPageShell`, `EditableLinesGrid`, `CustomFieldsSection`, `AuditTimelineDrawer`, `InvoicePrintTemplate`); logical CSS only (RTL parity), local fonts, no telemetry.

### Known gaps (carry into M7 / backlog)
- The API does not require `sourceDocumentId` for credit/debit notes (the web UI requires it).
- No `PATCH` endpoints for roles or workflows (the web pages cannot edit existing ones).
- `GET /iam/users` does not return each user's roles, so editing a user's roles in the web replaces them wholesale.
- `GET /audit` returns a bare array without a `total`, so the audit page cannot show a true page count.
- Partner AR/AP accounts, item-category GL accounts and UoM conversions are not editable in the web forms.
- The full live E2E (345/345) now passes against the live API/Web/DB, which exercises the API and page routes; a manual click-through of the M6 pages was not part of M7 part 1.

---

## 3. Next steps: M7 remainder (Tier 5 only, `F27`)

Live DB + full live E2E are DONE (see "M7 part 1 results" in §1). What remains:

1. **Tier 5 white-box adversarial hardening** (read the real implementation and attack it: auth/permission/scope bypass, input validation, race conditions / double-posting, ledger and posting invariants, money-precision, IDOR across company/branch, workflow bypass) plus the **whole-project integrity audit**. Re-run the full live gate (on a fresh DB, see `docs/handoff/TEST_READY.md`) after any fix.
2. Maintain strict RTL parity (logical CSS only), local fonts only, and `NEXT_TELEMETRY_DISABLED=1`.

### Open follow-ups (not blockers for Tier 5)
- **Test fragility on a used DB (2 tests):** `tests/e2e/tier1-domains/f18-accounting.test.ts:125` (fixed EUR/SAR exchange-rate date `2026-11-15` → `409` on rerun) and `tests/e2e/tier4-scenarios/s11*` (`testYear = max(2030, maxFY + 1)` drifts past the API's `2100` `fiscalYear` cap because other tests create random far-future fiscal years). Make both self-isolating.
- **Compose host port:** make it configurable (`${POSTGRES_PORT:-5432}:5432`) so a native PostgreSQL/Redis on the host does not collide (see the port-conflict note in §1).
- **Sales sequence consistency:** sales document creation DONE: sales and treasury payments now call `SequenceService.ensureSequence` before `nextValue`, like purchasing.
- **pnpm 11 warning:** `package.json` `pnpm.onlyBuiltDependencies` is ignored by pnpm 11 → move it to `pnpm-workspace.yaml`.
- Known web/API gaps listed in §2A ("Known gaps").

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

## 5. Verified current state (executed 2026-12-04, after M6)

Executed from the repo root with `$env:NEXT_TELEMETRY_DISABLED="1"` (pnpm may also be run as `npx pnpm@11.7.0 ...`):

```powershell
pnpm -r typecheck                                               # exit 0
pnpm --filter @erp/shared test                                  # exit 0 (25/25)
pnpm --filter @erp/api test                                     # exit 0 (19 files / 143 tests)
pnpm --filter @erp/web test                                     # exit 0 (7 files / 81 tests)
pnpm build                                                      # exit 0 (4/4 packages built)
pnpm exec vitest run --config tests/e2e/vitest.config.ts        # exit 0 without live servers: 116 passed / 229 skipped / 0 failed (43 files passed, 30 skipped)
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/   # 23/23 compliance tests (5 files)
```

> On a fresh clone run `pnpm build` **before** `pnpm --filter @erp/web test` (the web tests need `@erp/shared`'s `dist/`).
> The 229 skipped E2E tests are the ones that need live servers. In **M7 part 1** the full live run (`docker compose up -d`, `db:push --force`, `db:seed`, live API + Web, `ERP_REQUIRE_FULL_APP=1`) passed **73/73 files, 345/345 tests, 0 skipped, 0 failed** on a fresh DB (commands: `docs/handoff/TEST_READY.md`).

---

## 6. Before you resume

1. The repo is already under git (branch `main`, remote `origin` = `https://github.com/HoussamEddineSmati/Erp_Template.git`; M6 is commit `830463b`). Run `git pull` and `pnpm install`; on a fresh clone run `pnpm build` before the web tests.
2. To resume with a team, start `/teamwork` with `[skip-interview]` and paste this prompt:

```text
[skip-interview] Resume the ERP template build from HANDOFF.md.
M1, M2, M3, M4 (sales, purchasing, treasury, verticals), M5, M6 (apps/web feature pages, F25) and the E2E track are DONE and verified.
M7 part 1 is DONE: live Docker DB (db:push + seed) and the full live E2E under ERP_REQUIRE_FULL_APP=1 pass 345/345 (0 skipped) on a fresh DB.
Only M7 Tier 5 remains (white-box adversarial hardening + whole-project integrity audit — F27) plus the follow-ups in HANDOFF.md §3, following docs/handoff/PROJECT.md contracts and toolchain pins. Re-run the full live gate on a FRESH database after any fix (see docs/handoff/TEST_READY.md).
Integrity mode: development. Zero telemetry / no Google services.
```

To resume solo instead, ask the agent to `"continue from HANDOFF.md: M7 Tier 5 hardening and the integrity audit"`.
