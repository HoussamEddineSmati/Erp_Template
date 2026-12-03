# Reusable 60% ERP System Baseline

A production-ready **Modular Monolith ERP** starter with **Multi-Company & Multi-Branch** isolation, **Bilingual English/Arabic (`LTR` / `RTL`)** UI and print templates, **Append-Only Double-Entry Accounting & Stock Ledgers**, and a **60/40 Extension Contract** for client-specific verticals.

## Architecture & Workspace Layout

```text
ERP_Systems/
├── docs/architecture/          # 5 architecture & 60/40 extension reference docs
├── packages/
│   ├── shared/                 # @erp/shared: decimal.js money math, lifecycle, RBAC, ZATCA TLV QR, Zod DTOs, EN/AR i18n
│   └── database/               # @erp/database: 7 Drizzle PostgreSQL schemas (40 tables), migrations, deterministic seeders
├── apps/
│   ├── api/                    # @erp/api: NestJS 11 modular monolith (modules/core, modules/domains, modules/verticals)
│   └── web/                    # @erp/web: Next.js 15 App Router (/en LTR, /ar RTL, logical Tailwind, print templates)
├── tests/e2e/                  # Opaque-box E2E & compliance suite
└── docker-compose.yml          # PostgreSQL 16 + Redis 7 (+ optional MinIO 'storage' profile)
```

## Prerequisites

- **Node.js** `>= 20.0.0` (verified on `v24.13.0`)
- **pnpm** `>= 10.0.0` (`packageManager: pnpm@11.7.0`)
- **Docker** (for local PostgreSQL 16, Redis 7, and optional MinIO)

## Quick Start

1. Copy environment variables:
   ```bash
   cp .env.example .env
   ```
2. Install workspace dependencies:
   ```bash
   pnpm install
   ```
3. Start infrastructure services (PostgreSQL 16 + Redis 7):
   ```bash
   docker compose up -d
   # Optional MinIO object storage:
   # docker compose --profile storage up -d
   ```
4. Push Drizzle schema and run deterministic idempotent seeders:
   ```bash
   pnpm db:push
   pnpm db:seed
   ```
5. Run typecheck, build, and tests:
   ```bash
   pnpm -r typecheck
   pnpm build
   pnpm test
   ```
6. Start development servers:
   ```bash
   pnpm dev
   ```

## Self-Hosted & Privacy Compliance

- `NEXT_TELEMETRY_DISABLED=1` is enforced across `.env.example`, `turbo.json`, and root scripts.
- Zero external Google fonts (`next/font/google` is prohibited), zero Google APIs/CDNs, and zero third-party analytics or telemetry.
- Authentication uses self-hosted JWT + refresh token rotation (`bcryptjs`); file attachments use local filesystem or self-hosted S3-compatible MinIO.

## Documentation

- [01 — System Overview](docs/architecture/01-system-overview.md)
- [02 — Platform Engines](docs/architecture/02-platform-engines.md)
- [03 — Inventory & Accounting Ledgers](docs/architecture/03-inventory-and-accounting-ledgers.md)
- [04 — Database ERD Reference](docs/architecture/04-database-erd-reference.md)
- [05 — Building the Remaining 40%](docs/architecture/05-building-the-remaining-40-percent.md)
