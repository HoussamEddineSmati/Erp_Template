# ERP Template - Session Hand-off

**Updated:** 2026-12-04
**Status:** **ALL MILESTONES M1-M7 AND THE E2E TRACK ARE DONE AND VERIFIED - the template is complete.** M6 (`apps/web` feature pages, `F25`, 63 pages) landed in commit `830463b`. **M7 (Final Pass, `F27`) is DONE**: live DB + full live E2E plus Tier 5 white-box adversarial hardening and the whole-project integrity audit. Final gate on a fresh database: **84/84 E2E files, 407/407 tests, 0 skipped, 0 failed**. The Tier 5 change set is in the working tree (uncommitted at the time of writing).
**Workspace:** git repository, branch `main`, remote `origin` = `https://github.com/HoussamEddineSmati/Erp_Template.git` (see "Before you resume" below)

---

## 1. Where things stand

| # | Milestone | Scope | Status |
|---|-----------|-------|--------|
| M1 | Docs & Monorepo Foundation | `docs/architecture/01..05`, root configs, `@erp/shared`, `@erp/database` (7 schemas + seed) | ✅ DONE (gate passed) |
| M2 | `apps/api` Platform Core | `iam`, `org`, `sequences`, `workflow`, `audit`, `custom-fields`, `attachments`, `notifications`, `printing` (45 routes) | ✅ DONE (gate passed) |
| M3 | `apps/api` Master Data, Inventory & Accounting | `domains/master-data`, `domains/inventory` (`StockLedgerService`), `domains/accounting` (`PostingEngineService`, TB, GL) + all 5 M3 Challenger fixes | ✅ DONE (gate passed) |
| M4 | `apps/api` Commercial, Treasury & Verticals | `M4.1` Sales (`F19`) + shared prereqs, `M4.2` Purchasing (`F20`), `M4.3` Treasury (`F21`), `M4.4` Verticals (`F22`) | ✅ DONE (gate passed) |
| M5 | `apps/web` Shell, RTL & UI Kit | `/en` + `/ar`, logical Tailwind, local fonts, 7 ERP UI Kit components + `InvoicePrintTemplate` | ✅ DONE (gate passed) |
| E2E | E2E Test Suite | `tests/e2e/**` Compliance + Tiers 1-4 (73 files / 345 tests), `TEST_READY.md`; extended by Tier 5 to 84 files / 407 tests | ✅ DONE (gate passed) |
| M6 | `apps/web` Feature Pages (`F25`) | Login, Dashboard, Org, Master Data, Inventory, Sales (+ Print QR), Purchasing, Treasury, Accounting, Platform Admin (63 pages) + `GET /api/v1/dashboard/summary` | ✅ DONE (commit `830463b`) |
| **M7** | **Final Pass (`F27`)** | Docker `db:push` + `db:seed` + `db:harden`, live API+Web E2E `ERP_REQUIRE_FULL_APP=1`, build/typecheck, compliance, Tier 5 hardening + integrity audit | ✅ **DONE (2026-12-04): 84/84 files, 407/407 tests, 0 skipped** |

All milestones are complete. M7 summary and the full findings -> fixes table: **[docs/handoff/M7_TIER5_HARDENING.md](docs/handoff/M7_TIER5_HARDENING.md)**.

### M7 results (2026-12-04)
- **Final gate (fresh DB):** Docker Postgres (host port `5433` on this machine via `POSTGRES_PORT`) -> `pnpm db:push --force` -> `pnpm db:seed` -> `pnpm db:harden` -> `pnpm build` (**do not** export `NODE_ENV` for the build: `next build` fails with `NODE_ENV=development`) -> API `pnpm --filter @erp/api start:dev-local` (`NODE_ENV=development`; plain `start` forces production and refuses the dev placeholder secrets) with `DATABASE_URL` set and **default throttle settings** (no `THROTTLE_*`) -> web `pnpm --filter @erp/web start` -> `ERP_REQUIRE_FULL_APP=1 pnpm exec vitest run --config tests/e2e/vitest.config.ts` = **84/84 files, 407/407 tests, 0 skipped, 0 failed**. Post-run ledger invariants are clean (balanced JEs, contra mirrors, single reversal, sum of stock ledger = balances, paid = allocations, TB balanced, no duplicate numbers) and GL Inventory = stock value (1,076,023.0000).
- **Unit/static baselines:** typecheck 0 errors; `@erp/shared` 25; `@erp/api` 288; `@erp/web` 99; compliance 24.
- **Schema/seed workflow:** use **`db:push`, NOT `db:migrate`** (the `0001` migration is only the partial unique index `uq_stock_ledger_reversal_of_entry`, which the schema also declares, so `push` creates it; do not mix push and migrate on one DB). **`db:harden` must follow every `db:push`/`db:migrate`** (installs the append-only triggers; idempotent; also backfills `credited_amount`). `db:seed` is idempotent (permissions 85 = 81 core + 4 vertical, including the new `accounting:journal:post_control`; the `STKR` reversal series).
- **Existing databases** must run `db:push` + `db:seed` + `db:harden` (new permission, columns, indexes, triggers).
- **E2E infra:** global setup logs in once per seeded user and `ErpApiClient.loginCached` reuses the sessions, so the suite runs under production-default rate limits; the real `login()` stays for auth-behaviour tests. The suite still needs a **freshly seeded DB per run** (tests mutate seed data).
- **Port conflict:** a native PostgreSQL (5432) / Redis (6379) on the host collides with the docker ports (`28P01 auth_failed`). Set `POSTGRES_PORT=5433` (compose publishes `127.0.0.1:${POSTGRES_PORT:-5432}:5432`) and export `DATABASE_URL=postgresql://erp:erp_dev_password@127.0.0.1:5433/erp_db` (env vars override `.env` for API, seed, harden and e2e). Exact commands: `docs/handoff/TEST_READY.md`.
- **Tier 5 in one paragraph:** three adversarial audits (R1 security, R2 ledger/business invariants, R3 whole-project integrity), fixes in three parallel backend streams + frontend, two review rounds. Highlights: login/refresh rate limiting + atomic account lockout (`POST /iam/users/:id/unlock`), env validation with production-strict defaults (forgeable-JWT fallback removed, `JWT_REFRESH_SECRET` removed), CORS allow-list, web CSP/security headers, DB-level append-only triggers (`harden.sql`) + RESTRICT FKs + unique reversal indexes, stock adjustments now post to the GL, reversal vouchers from a dedicated `STKR` series, document-owned ledgers reversible only through their document, sales/purchasing lineage caps + `credited_amount`, realized FX gain/loss, base-amount approval thresholds, a global lock order (`docs/architecture/03` section 6), negative-stock recovery true-up. Details: `M7_TIER5_HARDENING.md`.
- **Earlier M7 fixes (part 1):** the seed includes the 4 `verticals:job_order:*` permissions; `seedDatabase()` is callable without args; purchasing, sales and treasury-payment creation call `SequenceService.ensureSequence` for the doc year before `nextValue`; vertical permission IDs use seed UUID group `10000024`.

---

## 2. Implemented M4 API Contracts & Seed Updates (consumed by M6 pages; verified live in M7)

> **Tier 5 contract changes** (429/413/409/422/503 mappings, adjustment/transfer/voucher response fields, CN/DN rules, `creditedAmount`, `accounting:journal:post_control`, `POST /iam/users/:id/unlock`) are tabulated in [docs/handoff/M7_TIER5_HARDENING.md](docs/handoff/M7_TIER5_HARDENING.md) section 4 and override anything below that they contradict.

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
   - Journals: API path is **`/accounting/journals`** (`GET`, `GET /:id`, `POST`, `POST /:id/reverse`); `PATCH`/`DELETE /:id` always return `405` (posted journals are immutable). The **web** URL is `/{locale}/accounting/journal-entries` (do not confuse the two). A manual journal `POST` creates the entry directly as **`POSTED`** (no draft step) and requires both `accounting:journal:create` and `accounting:journal:post` (plus `accounting:journal:post_control` when a line hits an AR/AP/Inventory/GRNI control account); reversal requires `accounting:journal:reverse` and only applies to manual journals (document-owned journals are reversed through their document, else `409`).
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

### Known gaps (backlog)
- Credit/debit notes: `sourceDocumentId` is enforced at **post** time (POSTED INVOICE/BILL, same partner/currency/rate, caps; Tier 5), not at draft creation; the web UI requires it at creation.
- No `PATCH` endpoints for roles or workflows (the web pages cannot edit existing ones).
- `GET /iam/users` does not return each user's roles, so editing a user's roles in the web replaces them wholesale.
- `GET /audit` returns a bare array without a `total`, so the audit page cannot show a true page count.
- Partner AR/AP accounts, item-category GL accounts and UoM conversions are not editable in the web forms.
- The full live E2E (407/407) passes against the live API/Web/DB, which exercises the API and page routes; a manual click-through of the M6 pages was not performed.

---

## 3. Project status: template complete; suggested next work

There is no remaining milestone. Open items (all documented in `docs/handoff/M7_TIER5_HARDENING.md` section 5) are deliberate deferrals, not blockers. Suggested next work, roughly by value:

1. **Segregation of duties:** forbid self-approval (creator != approver != poster) in `WorkflowService` / the post endpoints.
2. **Posting-date override bounds:** limit how far the client-supplied posting date may deviate from the document date.
3. **Draft-number gaps:** allocate gapless numbers at approval/post time instead of at draft creation (or define a void policy).
4. **Credit/debit a fully paid invoice/bill** without first unallocating the payment (customer/supplier credit or overpayment ledger).
5. **CSP nonces:** replace `script-src 'unsafe-inline'` with nonce + `strict-dynamic` in middleware (requires dynamic rendering).
6. **Shared throttler store** (e.g. Redis) before running more than one API instance; the Redis container is currently unused (reserved).
7. **Optional hardening/ops:** verify the pinned MinIO image tag (`storage` profile), real SMTP delivery (the dispatcher only logs), investigate the one intermittent `f22` job-order reverse failure seen under artificially short (40 s) access tokens, make the E2E suite self-resetting so it no longer needs a fresh DB per run.
8. **Web known gaps** (see "Known gaps" in section 2A): role/workflow `PATCH`, user roles in `GET /iam/users`, audit `total`, partner AR/AP accounts / category GL accounts / UoM conversions in web forms, manual click-through of the M6 pages.
9. **Project rules for any new work:** strict RTL parity (logical CSS only), local fonts only, `NEXT_TELEMETRY_DISABLED=1`, run `db:harden` after every `db:push`, keep the lock order in `docs/architecture/03` section 6.

---

## 4. Key reference docs (in the repo)

- [docs/handoff/PROJECT.md](docs/handoff/PROJECT.md): architecture, toolchain pins, feature inventory F1-F27, milestones, interface contracts (**read this first**)
- [docs/handoff/M7_TIER5_HARDENING.md](docs/handoff/M7_TIER5_HARDENING.md): Tier 5 findings -> fixes, operational changes, API contract changes, known issues, final verification
- [docs/handoff/TEST_READY.md](docs/handoff/TEST_READY.md) / [docs/handoff/TEST_INFRA.md](docs/handoff/TEST_INFRA.md): how to run the E2E suite and its env flags (`ERP_REQUIRE_M1`, `ERP_REQUIRE_FULL_APP`, ...)
- [docs/handoff/M3_CHALLENGER_FINDINGS.md](docs/handoff/M3_CHALLENGER_FINDINGS.md): historical M3 iteration-2 findings (all 5 resolved & verified in M3)
- [apps/api/src/modules/verticals/README.md](apps/api/src/modules/verticals/README.md): 60/40 vertical extension guide
- [docs/architecture/](docs/architecture/): the 5 architecture docs (03 section 6 = global lock order)

### Critical toolchain pins (do not upgrade)
`node >=24` / `pnpm >=11.7.0` (`packageManager: pnpm@11.7.0`) · `typescript@~5.9.3` (TS 7 breaks `@nestjs/cli`) · `zod@^3.25.76` (not v4) · `tailwindcss@^3.4.19` · `drizzle-orm@^0.45.4` · `next@^15.5.29`. pnpm 11 reads only registry/auth settings from `.npmrc` (the old `shamefully-hoist` pin was ignored and was removed; the workspace builds without hoisting); workspace settings live in `pnpm-workspace.yaml` (`allowBuilds`: esbuild, @swc/core, sharp; `@scarf/scarf` denied).

### Hard rules
- No telemetry: `NEXT_TELEMETRY_DISABLED=1`, `TURBO_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`. No `next/font/google`, no Google APIs/SDKs/CDNs, no analytics.
- Posted journals, stock ledger entries and audit logs are append-only (`REVERSED` contra-entries on cancellation); enforced by DB triggers installed with `db:harden`.
- `modules/core` never imports `domains` or `verticals`. `domains` never imports `verticals`.
- Zero IEEE-754 floating-point math for money/quantities/rates (`decimal.js` via `@erp/shared` only).
- The API is production-strict by default: only `NODE_ENV=development|test` (or `ALLOW_INSECURE_DEV_SECRETS=1`) allows dev placeholder secrets.

---

## 5. Verified current state (executed 2026-12-04, after M7)

Run from the repo root (pnpm may also be run as `npx pnpm@11.7.0 ...`). Do **not** set `NODE_ENV=development` when running `pnpm build`.

```powershell
$env:NEXT_TELEMETRY_DISABLED="1"; $env:TURBO_TELEMETRY_DISABLED="1"; $env:DO_NOT_TRACK="1"
pnpm -r typecheck                                               # exit 0
pnpm build                                                      # exit 0 (4/4 packages built)
pnpm --filter @erp/shared test                                  # 25
pnpm --filter @erp/api test                                     # 288
pnpm --filter @erp/web test                                     # 99
pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/   # 24 compliance tests
# Full live gate (fresh DB + live API/Web, see docs/handoff/TEST_READY.md):
$env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts   # 84 files / 407 tests, 0 skipped
```

> On a fresh clone run `pnpm build` **before** `pnpm --filter @erp/web test` (the web tests need `@erp/shared`'s `dist/`).
> Without live servers the same command skips the live tests; under `ERP_REQUIRE_FULL_APP=1` nothing may skip. The full live run needs a **fresh** database each time.

---

## 6. Before you resume

1. The repo is under git (branch `main`, remote `origin` = `https://github.com/HoussamEddineSmati/Erp_Template.git`; M6 is commit `830463b`; the M7 Tier 5 change set may still be uncommitted - check `git status`). Run `git pull` and `pnpm install`; on a fresh clone run `pnpm build` before the web tests. Copy `.env.example` to `.env`.
2. To continue with a team, start `/teamwork` with `[skip-interview]` and paste this prompt:

```text
[skip-interview] Continue the ERP template from HANDOFF.md.
M1-M7 (including Tier 5 hardening, F27) and the E2E track are DONE and verified: the full live E2E passes 84/84 files, 407/407 tests, 0 skipped on a fresh database. The template is complete.
Pick work from HANDOFF.md section 3 "Project status: template complete; suggested next work" (e.g. segregation of duties, posting-date bounds, draft-number gaps), following docs/handoff/PROJECT.md contracts, docs/handoff/M7_TIER5_HARDENING.md and the toolchain pins. Run db:harden after every db:push, keep the lock order in docs/architecture/03 section 6, and re-run the full live gate on a FRESH database after any change (docs/handoff/TEST_READY.md).
Integrity mode: development. Zero telemetry / no Google services.
```

To continue solo instead, ask the agent to `"continue from HANDOFF.md: pick the next item from 'Project status: template complete; suggested next work'"`.
