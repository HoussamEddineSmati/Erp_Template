# 01 — System Overview & Modular Monolith Architecture

## 1. Purpose & The 60/40 ERP Baseline Philosophy

This repository implements a production-ready **60% Reusable ERP System Baseline** engineered as a **Modular Monolith** with **Multi-Company** and **Multi-Branch** isolation, **Bilingual English/Arabic (`LTR` / `RTL`)** user experience, **Append-Only Double-Entry Accounting & Inventory Ledgers**, and strict **Self-Hosted Privacy Compliance**.

Instead of splitting tightly coupled financial, inventory, and commercial transactions across distributed microservices (which introduces eventual consistency, distributed sagas, and operational overhead), each client deployment runs a single ACID-transactional NestJS backend (`@erp/api`) paired with a Next.js App Router frontend (`@erp/web`) and PostgreSQL 16 (`@erp/database`):

- **Reusable 60% Core & Domains (`modules/core/*`, `modules/domains/*`):** Organization & Fiscal Calendar, IAM & Data Scope RBAC, Gapless Sequences, Approval Workflows, Immutable Audit Trail, Custom Fields, Attachments, Notifications, Bilingual Printing, Master Data, Inventory/Warehousing (Moving Weighted Average), Sales (O2C), Purchasing (P2P), Treasury, and Double-Entry Accounting.
- **Client-Specific 40% Verticals (`modules/verticals/*`):** Industry-specific entities, workflows, pricing calculations, manufacturing/service job orders, and domain extensions that plug into the 60% baseline through documented service contracts and `custom_data JSONB` fields without modifying core schemas or ledger engines.

---

## 2. Locked Technology Stack

| Layer | Technology & Version | Rationale |
|---|---|---|
| Runtime & Package Manager | Node.js `>= 20` (`v24.13.0`), `pnpm@11.7.0`, `turbo@^2.11.13` | Fast workspace topology, deterministic builds |
| Language & Type System | TypeScript `~5.9.3` (`strict: true`, `NodeNext`) | Strict compile-time contracts across packages |
| Shared Domain Logic | `@erp/shared` (`decimal.js@^10.6.0`, `zod@^3.25.76`) | Zero IEEE-754 float math; unified DTO & i18n contracts |
| Database & ORM | PostgreSQL 16 (`pg@^8.23.1`), `drizzle-orm@^0.45.4`, `drizzle-kit@^0.31.11` | Strongly typed SQL, row-level `FOR UPDATE` locking, `NUMERIC(19,4)`/`(19,6)` |
| Backend API | NestJS 11 (`@nestjs/core@^11.2.12`, `@nestjs/jwt@^11.0.2`, `@nestjs/swagger@^11.4.8`) | Clean DI modular monolith, guards, Swagger OpenAPI |
| Cache & Queue Support | Redis 7 (`ioredis@^6.1.0`) | Ephemeral caching and background job support |
| Object Storage | Local Filesystem or S3-compatible MinIO (`@aws-sdk/client-s3@^3.1179.0`) | Self-hosted attachment persistence |
| Frontend UI | Next.js 15 App Router (`next@^15.5.29`, `react@^19.3.1`), Tailwind CSS `^3.4.19` | Server/Client App Router, logical RTL utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`) |
| Testing | Vitest `^5.1.2` | Unit, invariant, and opaque-box E2E verification |

---

## 3. Multi-Company & Multi-Branch Isolation Model

Every business table carries an explicit tenant/operational boundary:

1. **Company Boundary (`company_id`):** Hard tenant isolation. Chart of Accounts, Fiscal Years, Fiscal Periods, Partners, Items, Tax Rates, Exchange Rates, Sequences, and Ledgers belong to a `company_id`. Cross-company queries are forbidden.
2. **Branch Boundary (`branch_id`):** Operational isolation within a company. Warehouses, Document Sequences, Sales/Purchase Documents, Payment Entries, and Journal Entries record `branch_id`.
3. **Request Context & Scope Enforcement (`RequestContext` + `ScopeGuard`):**
   - Authenticated requests carry `{ userId, companyId, activeBranchId, roleIds, permissions, effectiveScope }`.
   - `DataScope` follows the hierarchy `ALL > COMPANY > BRANCH > OWN`:
     - `ALL`: Full cross-branch access within the company (and system admin functions).
     - `COMPANY`: All branches inside the user's `company_id`.
     - `BRANCH`: Restricted to records matching the user's assigned/active `branch_id`.
     - `OWN`: Restricted to records where `created_by_user_id = userId` inside the active branch.

---

## 4. Strict Unidirectional Dependency Graph (60/40 Contract)

```text
+-----------------------------------------------------------------------+
|                         apps/web (@erp/web)                           |
|       Next.js 15 App Router (/en LTR, /ar RTL, Print Templates)       |
+-----------------------------------+-----------------------------------+
                                    | HTTP JSON + @erp/shared
                                    v
+-----------------------------------------------------------------------+
|                         apps/api (@erp/api)                           |
|                                                                       |
|  +-----------------------------------------------------------------+  |
|  |       modules/verticals/*  (Client-Specific 40% Extensions)     |  |
|  +---------------+---------------------------------+---------------+  |
|                  |                                 |                  |
|                  v                                 v                  |
|  +-------------------------------+   +-----------------------------+  |
|  |    modules/domains/*          |   |   modules/core/*            |  |
|  |  (master-data, inventory,     |-->|  (iam, org, sequences,      |  |
|  |   sales, purchasing,          |   |   workflow, audit, custom,  |  |
|  |   treasury, accounting)       |   |   attachments, notify,print)|  |
|  +---------------+---------------+   +--------------+--------------+  |
|                  |                                  |                 |
+------------------+----------------------------------+-----------------+
                   |                                  |
                   v                                  v
+----------------------------------+  +---------------------------------+
|   packages/database (@erp/db)    |  |   packages/shared (@erp/shared) |
|  7 Drizzle Schemas (40 Tables)   |->|  money, lifecycle, RBAC, QR,    |
|  client.ts (withTransaction)     |  |  Zod DTOs, EN/AR Dictionaries   |
+----------------------------------+  +---------------------------------+
```

### Dependency Invariants
- `modules/core/*` **NEVER** imports from `modules/domains/*` or `modules/verticals/*`.
- `modules/domains/*` **NEVER** imports from `modules/verticals/*`.
- `modules/verticals/*` integrates with `core` and `domains` exclusively via exported NestJS services (`WorkflowService`, `SequenceService`, `StockLedgerService`, `PostingEngineService`, `CustomFieldsService`, `AuditService`) and `custom_data JSONB`.
- `packages/database/src/schema/*.schema.ts` imports only `drizzle-orm` and sibling schema files so `drizzle-kit generate` runs deterministically without compiling downstream apps.

---

## 5. Monorepo Directory Structure

```text
ERP_Systems/
├── docs/architecture/          # 01..05 technical architecture & extension reference
├── packages/
│   ├── shared/                 # @erp/shared: money.ts, document-lifecycle.ts, permissions.ts,
│   │                           # einvoice-qr.ts, dto/*, i18n/{en,ar,index}.ts
│   └── database/               # @erp/database: 7 Drizzle schema files (40 tables), client.ts,
│                               # migrations/*, deterministic seed.ts
├── apps/
│   ├── api/                    # @erp/api: NestJS 11 modular monolith
│   └── web/                    # @erp/web: Next.js 15 App Router bilingual UI
├── tests/e2e/                  # Opaque-box 4-tier E2E & compliance test suite
├── docker-compose.yml          # PostgreSQL 16 + Redis 7 (+ optional MinIO 'storage' profile)
├── pnpm-workspace.yaml         # Workspace packages + pnpm 11 allowBuilds
├── turbo.json                  # Turborepo v2 task graph & globalEnv
├── tsconfig.base.json          # Shared strict TypeScript NodeNext base config
├── .npmrc                      # shamefully-hoist=true, auto-install-peers=true
├── .env.example                # Self-hosted configuration with NEXT_TELEMETRY_DISABLED=1
└── package.json                # Root scripts (cross-env Windows-safe) & locked devDeps
```

---

## 6. Financial & Ledger Integrity Principles

1. **Zero IEEE-754 Floating-Point Math:** All monetary, quantity, discount, tax, FX, and Moving Weighted Average (MWA) calculations run through `@erp/shared/money` backed by `decimal.js` (`precision: 28`, `ROUND_HALF_UP`).
2. **Exact Database Precision:**
   - All monetary columns use PostgreSQL `NUMERIC(19, 4)`.
   - All quantities, UoM conversion factors, FX rates, and tax rates use PostgreSQL `NUMERIC(19, 6)`.
   - Drizzle `numeric(...)` columns map to TypeScript `string` (`mode: 'string'`) to eliminate implicit JS `number` coercion.
3. **Immutable Append-Only Ledgers:**
   - Posted `journal_entries`, `journal_entry_lines`, `stock_ledger_entries`, and `audit_logs` are never updated (except reversal link pointers `reversed_by_entry_id` and `status = 'REVERSED'`) and never deleted.
   - Cancellations emit full contra-reversal entries so every historical balance and audit state remains reproducible.

---

## 7. Bilingual EN/AR RTL & Self-Hosted Privacy Compliance (R5)

- **Bilingual Routing & Logical CSS:**
  - `/en/*` renders `<html lang="en" dir="ltr">`.
  - `/ar/*` renders `<html lang="ar" dir="rtl">`.
  - All layout spacing and alignment uses logical Tailwind utilities (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `text-end`, `border-s`, `border-e`) so switching locales mirrors the UI cleanly.
  - Printable documents (`InvoicePrintTemplate`) render bilingual labels and embed ZATCA-compliant UTF-8 TLV Base64 QR codes (`@erp/shared/einvoice-qr`).
- **Zero External Telemetry or Google Dependencies:**
  - `NEXT_TELEMETRY_DISABLED=1` is set in `.env.example`, `turbo.json`, root `package.json` scripts, and `apps/web/next.config.*`.
  - `next/font/google`, `fonts.googleapis.com`, `fonts.gstatic.com`, Google SDKs/APIs, and third-party analytics/trackers are strictly prohibited. All typography uses local/system font stacks, authentication uses self-hosted JWT + `bcryptjs`, and storage uses local FS or self-hosted MinIO.

---

## 8. Deployment Topology

```text
  [ Browser (EN LTR / AR RTL) ]
               |
               v
  [ @erp/web (Next.js 15 :3000) ]  --->  [ @erp/api (NestJS 11 :4000) ]
                                            |         |          |
                                            v         v          v
                                     [ PostgreSQL 16 ] [ Redis 7 ] [ Local FS / MinIO ]
                                         (:5432)        (:6379)         (:9000)
```

For development and single-client production deployments, `docker-compose.yml` provisions `postgres:16-alpine`, `redis:7-alpine`, and an optional `minio` service under `--profile storage`.
