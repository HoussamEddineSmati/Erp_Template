# Project: Reusable 60% ERP System Baseline (Modular Monolith + Bilingual EN/AR RTL)

## Architecture
- **Style**: Modular Monolith (`apps/api` NestJS 11 single deployable per client) + Next.js 15 App Router frontend (`apps/web`) + Shared domain contracts (`packages/shared`) + Drizzle ORM PostgreSQL 16 schema & migrations (`packages/database`).
- **Multi-Tenancy**: Multi-Company (`company_id`) and Multi-Branch (`branch_id`) tenant/scope isolation enforced across schemas, `RequestContext`, `ScopeGuard` (`ALL | COMPANY | BRANCH | OWN`), fiscal periods, warehouses, and sequences.
- **Strict Dependency Graph (60/40 Contract)**:
  - `apps/web` -> HTTP JSON + `@erp/shared` Zod DTOs / `money` / `einvoice-qr` / `i18n`
  - `apps/api/src/modules/verticals/*` (Client-Specific 40%) -> `modules/domains/*` & `modules/core/*` -> `packages/database` & `packages/shared`
  - **Rule**: `modules/domains/*` NEVER imports `modules/verticals/*`. `modules/core/*` NEVER imports `modules/domains/*` or `modules/verticals/*`.
- **Immutable Append-Only Ledgers**: Posted `journal_entries` (`journal_entry_lines`) and `stock_ledger_entries` are NEVER updated or deleted; cancellations post contra-reversal entries (`REVERSED`).
- **Toolchain pins (`engines`: node `>=24`, pnpm `>=11.7.0`; `packageManager: pnpm@11.7.0`; Windows-verified)**:
  - `typescript@~5.9.3` (CRITICAL: npm `latest` is `7.0.2`, incompatible with `@nestjs/cli@11.0.24`)
  - `zod@^3.25.76` (CRITICAL: pin v3, avoid v4 breaking API changes)
  - `tailwindcss@^3.4.19` + `postcss` + `autoprefixer` (pure JS, full logical RTL utilities `ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `text-end`)
  - `drizzle-orm@^0.45.4`, `drizzle-kit@^0.31.11`, `pg@^8.23.1`, `@types/pg@^8.23.1`
  - `decimal.js@^10.6.0`, `vitest@^5.1.2`, `turbo@^2.11.13`, `tsx@^4.23.15`
  - `@nestjs/{core,common,platform-express}@^11.2.12`, `@nestjs/jwt@^11.0.2`, `@nestjs/swagger@^11.4.8`, `@nestjs/cli@^11.0.24`, `reflect-metadata@^0.2.2`, `rxjs@^7.8.2`, `bcryptjs@^3.0.3`, `@nestjs/throttler@~6.8.0`, `@aws-sdk/client-s3@^3.1179.0`, `qrcode@^1.5.4`, `helmet@^8.3.0`
  - `next@^15.5.29`, `react@^19.3.1`, `react-dom@^19.3.1`, `lucide-react@^1.84.0`, `qrcode@^1.5.4`
  - pnpm 11 reads only registry/auth settings from `.npmrc`; the former `shamefully-hoist` "locked pin" was ignored by pnpm 11 and was removed (the workspace builds, tests and runs without hoisting). Workspace settings live in `pnpm-workspace.yaml`: `allowBuilds` (esbuild, @swc/core, sharp allowed; `@scarf/scarf` denied; replaces the ignored `package.json` `pnpm.onlyBuiltDependencies`).
  - `ioredis` is **not** a dependency: the Redis container in `docker-compose.yml` is reserved (password-protected, unused by the API). Rate limiting is an in-memory per-process throttler.
- **Privacy & Self-Hosted Compliance (R5)**:
  - `NEXT_TELEMETRY_DISABLED=1`, `TURBO_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1` in `.env.example`, `turbo.json`, `package.json` scripts, `next.config.*`.
  - **Zero** `next/font/google`, **zero** Google APIs/SDKs/CDNs (`fonts.googleapis.com`, `fonts.gstatic.com`), **zero** third-party analytics/telemetry. Self-hosted JWT + local FS / S3-compatible MinIO only.

## Code Layout
```
Erp_Template/
├── docs/architecture/
│   ├── 01-system-overview.md
│   ├── 02-platform-engines.md
│   ├── 03-inventory-and-accounting-ledgers.md
│   ├── 04-database-erd-reference.md
│   └── 05-building-the-remaining-40-percent.md
├── packages/
│   ├── shared/                 # @erp/shared
│   │   └── src/{money.ts,document-lifecycle.ts,permissions.ts,einvoice-qr.ts,dto/*,i18n/{en,ar,index}.ts,__tests__/*}
│   └── database/               # @erp/database
│       ├── drizzle.config.ts   # tablesFilter ['!v_*'] (vertical tables survive db:push --force)
│       ├── migrations/
│       └── src/{client.ts,seed.ts,harden.ts,harden.sql,index.ts,schema/{org,iam,platform,master-data,inventory,commercial,accounting}.schema.ts}
├── apps/
│   ├── api/                    # @erp/api (NestJS 11)
│   │   └── src/
│   │       ├── main.ts, app.module.ts
│   │       ├── common/{config,db,filters,guards,interceptors,context,throttle}/*   # config/env.ts = fail-fast env validation
│   │       └── modules/
│   │           ├── core/{iam,org,sequences,workflow,audit,custom-fields,attachments,notifications,printing}/*
│   │           ├── domains/{ledger-domains.module.ts,commercial-domains.module.ts,master-data,inventory,accounting,sales,purchasing,treasury,dashboard,commercial-integrity}/*
│   │           └── verticals/{verticals.module.ts,README.md,sample-vertical/*}
│   └── web/                    # @erp/web (Next.js 15 App Router)
│       ├── security-headers.mjs # CSP + security headers (applied by next.config.mjs)
│       └── src/
│           ├── middleware.ts
│           ├── lib/{api-client.ts,auth.ts,i18n.ts}
│           ├── components/{erp/*,print/InvoicePrintTemplate.tsx}
│           └── app/[locale]/{layout.tsx,login/*,(erp)/*}
├── tests/
│   └── e2e/                    # Opaque-box E2E & Compliance Suite (Tiers 1-4) + tier5-hardening/ (84 files / 407 tests)
├── docker-compose.yml          # PostgreSQL 16 + Redis 7 (reserved, unused by the API) (+ optional MinIO profile)
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── .npmrc                      # registry/auth only (pnpm 11)
├── .env.example
├── .gitignore
├── package.json
└── README.md
```

## Feature Inventory
Every Survey feature assigned to a milestone (0 unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | Architecture Docs (R1) | 5 docs (`01-system-overview.md`..`05-building-the-remaining-40-percent.md`) documenting Modular Monolith, Multi-Company/Branch, Engines, Ledgers, ERD, 60/40 contract | M1 | Survey 1 |
| F2 | Monorepo Root & Tooling (R2) | `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `docker-compose.yml` (PG16 + Redis7), `.npmrc`, `.env.example` (`NEXT_TELEMETRY_DISABLED=1`), `.gitignore`, `README.md` | M1 | Survey 1 |
| F3 | `@erp/shared` Money Math | `money.ts` (`decimal.js`, zero IEEE-754 float math, line/discount/15% VAT/FX/MWA/balance equality) + Vitest tests | M1 | Survey 1 |
| F4 | `@erp/shared` Lifecycle, RBAC, QR, DTOs, i18n | `document-lifecycle.ts`, `permissions.ts` (`module:resource:action` + `DataScope`), `einvoice-qr.ts` (UTF-8 TLV Base64), Zod DTOs, `i18n/{en,ar}.ts` + Vitest tests | M1 | Survey 1 & 2 |
| F5 | `@erp/database` 7 Drizzle Schemas & Migrations | `org`, `iam`, `platform`, `master-data`, `inventory`, `commercial`, `accounting` (`NUMERIC(19,4)` money, `NUMERIC(19,6)` qty/FX, `custom_data` JSONB) + Drizzle migrations | M1 | Survey 1 |
| F6 | `@erp/database` Deterministic Seeders | Idempotent EN/AR IFRS/SME Chart of Accounts, 15% VAT, UoM + conversions, Roles/Permissions, Multi-Branch Demo Company, Fiscal Year/Periods, Warehouses, Sample Items/Partners | M1 | Survey 1 |
| F7 | `apps/api` Bootstrap & Common | NestJS 11 setup, `withTransaction` Drizzle provider, `RequestContext`, global Zod validation pipe, exception filter, `/health` | M2 | Survey 2 |
| F8 | `modules/core/iam` | Self-hosted JWT + Refresh token rotation (`bcryptjs`), `AuthController`, `JwtAuthGuard`, `PermissionsGuard`, `ScopeGuard` (`ALL\|COMPANY\|BRANCH\|OWN`) | M2 | Survey 2 |
| F9 | `modules/core/org` | Multi-Company, Multi-Branch, Fiscal Years & Fiscal Periods CRUD + open-period resolution | M2 | Survey 2 |
| F10 | `modules/core/sequences` | `SequenceService.nextValue(tx, ...)` with `SELECT ... FOR UPDATE` gapless `{PREFIX}-{BRANCH}-{YYYY}-{SEQ:5}` | M2 | Survey 2 |
| F11 | `modules/core/workflow` | `WorkflowService` configurable approval rules & steps, lifecycle transition enforcement, vertical hook registry | M2 | Survey 2 |
| F12 | `modules/core/audit` | Immutable `AuditService.log(tx, ...)` & read-only `AuditController` | M2 | Survey 2 |
| F13 | `modules/core/custom-fields` | `CustomFieldsService` field definitions CRUD & `custom_data JSONB` validator | M2 | Survey 2 |
| F14 | `modules/core/attachments` & `notifications` | Local FS / S3-MinIO `StorageProvider` abstraction + `NotificationsService` | M2 | Survey 2 |
| F15 | `modules/core/printing` | Bilingual EN/AR LTR/RTL HTML/CSS print template renderer with embedded TLV Base64 QR | M2 | Survey 2 |
| F16 | `modules/domains/master-data` | Unified Partners (Customer/Supplier/Both), Items, Categories, UoM Conversions, Price Lists | M3 | Survey 2 |
| F17 | `modules/domains/inventory` | `StockLedgerService` (`FOR UPDATE` balance locks, negative-stock rejection, Moving Weighted Average, append-only ledger + contra-reversals), Warehouses, Balances, Adjustments/Transfers | M3 | Survey 2 |
| F18 | `modules/domains/accounting` | `PostingEngineService` (open fiscal period, leaf accounts, AR/AP partner requirement, `SUM(debit)===SUM(credit)`, multi-currency, contra-reversals `REVERSED`), CoA, Journals (`/accounting/journals`), Trial Balance, General Ledger | M3 | Survey 2 |
| F19 | `modules/domains/sales` (O2C) | Quotations, Sales Orders, Delivery Notes (Stock OUT), Sales Invoices (Accounting post + TLV QR + Print + Reversal) | M4 | Survey 2 |
| F20 | `modules/domains/purchasing` (P2P) | Purchase Orders, Goods Receipts (Stock IN + MWA update), Supplier Bills (Accounting post + Reversal) | M4 | Survey 2 |
| F21 | `modules/domains/treasury` | Bank/Cash Accounts, Payment Entries (`RECEIPT`/`PAYMENT`), Payment Allocations against `SALES_INVOICE`/`SUPPLIER_BILL` targets + Accounting post/reversal | M4 | Survey 2 |
| F22 | `modules/verticals` (60/40 Extension Slot) | Extension slot module, `README.md` vertical blueprint, sample vertical demonstrating `WorkflowService`, `SequenceService`, `StockLedgerService`, `PostingEngineService`, `custom_data` | M4 | Survey 2 |
| F23 | `apps/web` Shell, RTL & Compliance | Next.js 15 App Router `/en` (`dir="ltr"`) & `/ar` (`dir="rtl"`), logical Tailwind CSS (`ms-*`/`me-*`/`ps-*`/`pe-*`/`text-start`/`text-end`), local/system fonts (NO `next/font/google`), `NEXT_TELEMETRY_DISABLED=1`, API/Auth client | M5 | Survey 2 |
| F24 | `apps/web` Reusable ERP UI Kit | `ErpShell`, `ErpDataTable`, `DocumentPageShell`, `EditableLinesGrid`, `CustomFieldsSection`, `AuditTimelineDrawer`, `InvoicePrintTemplate` (print-to-PDF + TLV QR) | M5 | Survey 2 |
| F25 | `apps/web` Feature Pages | Login, Dashboard (`GET /api/v1/dashboard/summary`), Org, Master Data, Inventory, Sales (+ Print QR), Purchasing, Treasury, Accounting (CoA, Journal Entries at `/accounting/journal-entries`, Trial Balance, GL), Platform Admin — 63 pages | M6 | Survey 2 |
| F26 | E2E Testing Suite (Tiers 1-4) & Verification | Opaque-box 4-tier test suite (`TEST_INFRA.md` -> `TEST_READY.md`) + `Vitest` ledger/engine invariants + RTL/compliance verification | E2E Track | Survey 2 |
| F27 | Final E2E Pass & Tier 5 Hardening | 100% pass of Tiers 1-4, Docker `drizzle-kit push` + seed + `db:harden`, Tier 5 white-box adversarial hardening (R1 security, R2 ledger/business invariants, R3 integrity) & whole-project integrity audit; `docs/handoff/M7_TIER5_HARDENING.md` | M7 (Final) ✅ DONE | Survey 2 |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Architecture Docs & Monorepo Foundation | F1–F6 (`docs/architecture/*`, root configs, `@erp/shared`, `@erp/database`) | none | DONE (sub_orch_m1) |
| M2 | `apps/api` Platform Core | F7–F15 (NestJS 11 bootstrap, common, all 9 `modules/core/*`, domain/vertical stubs) | M1 | DONE (sub_orch_m2_gen2) |
| M3 | `apps/api` Master Data, Inventory & Accounting | F16–F18 (`master-data`, `inventory`, `accounting` + ledger unit tests + M3 Challenger fixes) | M2 | DONE (sub_orch_m3) |
| M4 | `apps/api` Commercial, Treasury & Verticals | F19–F22 (`sales`, `purchasing`, `treasury`, `modules/verticals/*`) | M3 | DONE (M4.1–M4.4 Gate PASS) |
| M5 | `apps/web` Shell, RTL & ERP UI Kit | F23–F24 (Next.js 15 `/en`+`/ar` RTL, logical CSS, local fonts, 7 UI Kit components) | M1 | DONE (sub_orch_m5_gen2) |
| M6 | `apps/web` Feature Pages | F25 (All ERP pages across Dashboard, Org, Master, Inventory, Sales+Print, Purchasing, Treasury, Accounting, Admin) | M4, M5 | DONE (commit `830463b`) |
| E2E | E2E Testing Track (Parallel) | F26 (`TEST_INFRA.md`, `tests/e2e/**` Tiers 1–4, `TEST_READY.md`) | M1 (runs parallel to M2–M6) | DONE (e2e_orch) |
| M7 | Final Milestone (E2E Tiers 1–4 + Tier 5) | F27 (100% E2E pass, build/typecheck, compliance, Docker DB push/seed/harden, Tier 5 adversarial hardening, whole-project audit) | M6, E2E (`TEST_READY.md`) | ✅ DONE (2026-12-04): 84/84 files, 407/407 tests, 0 skipped |

**M7 (2026-12-04, DONE).** Final gate on a FRESH database: Docker Postgres 16 -> `db:push --force` (NOT `db:migrate`; the `0001` migration is only the partial unique index `uq_stock_ledger_reversal_of_entry`, which the schema also declares, so `push` creates it; never mix `push` and `migrate`) -> `db:seed` (idempotent; permissions 85 = 81 core + 4 vertical) -> `db:harden` (append-only triggers + `credited_amount` backfill; run after every `db:push`) -> `pnpm build` (no `NODE_ENV` exported) -> API `start:dev-local` + web `start` (default throttles) -> `ERP_REQUIRE_FULL_APP=1` E2E = **84/84 files, 407/407 tests, 0 skipped, 0 failed**; ledger invariants clean and GL Inventory = stock value. Unit baselines: typecheck 0, `@erp/shared` 25, `@erp/api` 288, `@erp/web` 99, compliance 24. The suite requires a freshly seeded DB per run (tests mutate seed data); setup logins are cached (`ErpApiClient.loginCached`) so it runs under production-default rate limits.

**Tier 5 (R1 security / R2 ledger & business invariants / R3 whole-project integrity; 2 review rounds)** - full findings -> fixes table, operational changes, API contract changes and known issues in [`M7_TIER5_HARDENING.md`](M7_TIER5_HARDENING.md). Contract additions: production-strict env validation (`apps/api/src/common/config/env.ts`; only `NODE_ENV=development|test` or `ALLOW_INSECURE_DEV_SECRETS=1` allow dev secrets; `JWT_REFRESH_SECRET` removed), `429` rate limits + account lockout + `POST /iam/users/:id/unlock`, `413` uploads, PG error mapping (`409`/`422`/`503`), permission `accounting:journal:post_control`, `STKR` reversal series, stock adjustments post to the GL, generic reversal endpoints limited to manual journals / stand-alone adjustment-transfer vouchers, CN/DN lineage caps with `credited_amount` (open balance = `grandTotal - paidAmount - creditedAmount`), realized FX gain/loss, DB-level append-only triggers (`harden.sql`), global lock order (`docs/architecture/03` section 6). **Deferred:** segregation of duties, posting-date override bounds, draft-number gaps, credit/debit of fully paid documents, CSP `'unsafe-inline'`, in-memory throttler.

## Interface Contracts

### 1. `@erp/database` Canonical Schema & Precision Contract
All 7 files under `packages/database/src/schema/`:
- **Precision**: `numeric(..., { precision: 19, scale: 4 })` for ALL monetary columns (`amount`, `unit_price`, `unit_cost`, `avg_unit_cost`, `total_value`, `subtotal`, `tax_total`, `grand_total`, `debit`, `credit`, `base_debit`, `base_credit`, `credit_limit`, `min_amount`, etc.); `numeric(..., { precision: 19, scale: 6 })` for ALL quantities and FX/tax rates (`qty`, `base_qty`, `qty_on_hand`, `qty_delta`, `conversion_factor`, `exchange_rate`, `rate`, `tax_rate`).
- **7 Schema Files (~38 normalized tables)**:
  1. `org.schema.ts`: `companies`, `branches`, `fiscal_years`, `fiscal_periods`
  2. `iam.schema.ts`: `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `refresh_tokens`
  3. `platform.schema.ts`: `document_sequences`, `workflow_definitions`, `workflow_steps`, `audit_logs`, `custom_field_definitions`, `attachments`, `notifications`
  4. `master-data.schema.ts`: `units_of_measure`, `uom_conversions`, `item_categories`, `items`, `partners`, `price_lists`, `price_list_items`
  5. `inventory.schema.ts`: `warehouses`, `stock_balances`, `stock_ledger_entries`
  6. `commercial.schema.ts`: `sales_documents`, `sales_document_lines`, `purchase_documents`, `purchase_document_lines`, `bank_cash_accounts`, `payment_entries`, `payment_allocations`
  7. `accounting.schema.ts`: `currencies`, `exchange_rates`, `tax_rates`, `accounts`, `journal_entries`, `journal_entry_lines`

### 2. `@erp/shared` ↔ `apps/api` & `apps/web`
- `money.ts`: `toDecimal`, `roundMoney`, `roundQty`, `roundRate`, `calculateLineAmounts`, `calculateDocumentTotals`, `convertCurrency`, `assertBalanced`, `calculateMovingWeightedAverage` (100% `decimal.js`).
- `document-lifecycle.ts`: `DocumentStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'POSTED' | 'REVERSED'`, `canTransition`, `assertValidTransition`.
- `permissions.ts`: `DataScope = 'ALL' | 'COMPANY' | 'BRANCH' | 'OWN'`, `PermissionCode = '${module}:${resource}:${action}'`, `CORE_PERMISSIONS`, `hasPermission`.
- `einvoice-qr.ts`: `encodeZatcaTlvQr`, `decodeZatcaTlvQr` (Tags 1–5 with UTF-8 byte lengths via `TextEncoder`/`Buffer.byteLength`, Base64).
- `i18n/{en,ar,index}.ts`: Typed EN & AR dictionaries.

### 3. `apps/api` Core ↔ Domains ↔ Verticals
- `SequenceService.nextValue(tx, { companyId, branchId, docType, date })` -> `{ formattedNumber, fiscalYear, seqNumber }` (`FOR UPDATE`, `{PREFIX}-{BRANCH}-{YYYY}-{SEQ:5}`).
- `WorkflowService.transition(tx, { companyId, branchId, docType, docId, currentStatus, action, actorUserId, actorRoleIds, amount?, comment? })` + `registerHook(docType, hook)`.
- `StockLedgerService.recordMovement(tx, input)` (`FOR UPDATE` on `stock_balances`, negative-stock rejection, MWA cost, append-only `stock_ledger_entries`) & `reverseVoucher(tx, params)`.
- `PostingEngineService.postEntry(tx, input)` (open fiscal period, leaf accounts only, AR/AP partner required, `SUM(baseDebit) === SUM(baseCredit)`, multi-currency lines, append-only) & `reverseEntry(tx, params)` (contra-entry + `REVERSED`).
- `CustomFieldsService.validateCustomData(companyId, entityType, customData)` & `AuditService.log(tx, entry)`.

### 4. Tier 5 additions (M7)
- `PostingEngineService.postEntry` rejects manual journals on AR/AP/Inventory/GRNI control accounts without `accounting:journal:post_control`; `reverseEntry` accepts only manual journals from the generic endpoint (document-owned journals are reversed by their document).
- `StockLedgerService.reverseVoucher` numbers reversals from the `STKR` series and returns `contraJournalEntryId`; `createAdjustment` returns `journalEntryId` / `journalEntryNumber`; `createTransfer` returns `journalEntryId`.
- Every posting/reversal flow follows the global lock order in `docs/architecture/03-inventory-and-accounting-ledgers.md` section 6.
- Ledger append-only is enforced in three layers (service logic, RESTRICT FKs + unique reversal indexes, `harden.sql` triggers).
