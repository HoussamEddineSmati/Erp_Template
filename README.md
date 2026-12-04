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
├── tests/e2e/                  # Opaque-box E2E, compliance & Tier 5 hardening suite (84 files / 407 tests)
└── docker-compose.yml          # PostgreSQL 16 + Redis 7 (reserved, unused by the API) (+ optional MinIO 'storage' profile)
```

## Prerequisites

- **Node.js** `>= 24` (the API scripts use `node --env-file-if-exists`)
- **pnpm** `>= 11.7.0` (`packageManager: pnpm@11.7.0`)
- **Docker** (for local PostgreSQL 16, Redis 7 (reserved; not used by the API yet), and optional MinIO)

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
   If a native PostgreSQL already listens on 5432, set `POSTGRES_PORT=5433` (and the same port in `DATABASE_URL`) first.
4. Push the Drizzle schema, run the deterministic idempotent seeders, then install the append-only ledger triggers:
   ```bash
   pnpm db:push        # use push, not db:migrate (never mix them on one database)
   pnpm db:seed
   pnpm db:harden      # run after EVERY db:push; idempotent (append-only triggers + credited_amount backfill)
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
   Or run the built apps: `pnpm --filter @erp/api start:dev-local` (forces `NODE_ENV=development`; `:4000`) and `pnpm --filter @erp/web start` (`:3000`). Plain `pnpm --filter @erp/api start` forces `NODE_ENV=production` and refuses the `.env.example` placeholder secrets. Do not export `NODE_ENV=development` for `pnpm build` (`next build` fails).

## Self-Hosted & Privacy Compliance

- `NEXT_TELEMETRY_DISABLED=1` is enforced across `.env.example`, `turbo.json`, and root scripts.
- Zero external Google fonts (`next/font/google` is prohibited), zero Google APIs/CDNs, and zero third-party analytics or telemetry.
- Authentication uses self-hosted JWT access tokens + opaque rotating refresh tokens (`bcryptjs`); file attachments use local filesystem or self-hosted S3-compatible MinIO.
- The API is **production-strict by default**: fail-fast env validation requires a real `JWT_ACCESS_SECRET`, `DATABASE_URL`, and `CORS_ORIGINS` unless `NODE_ENV` is `development`/`test`. Login/refresh are rate-limited with per-account lockout; the web app ships a CSP and security headers; ledger tables are append-only at the database level (`db:harden`). See `.env.example` and `docs/handoff/M7_TIER5_HARDENING.md`.

## Status

All milestones M1–M7 are complete. Full live E2E (fresh DB, `ERP_REQUIRE_FULL_APP=1`): 84/84 files, 407/407 tests, 0 skipped. Unit baselines: `@erp/shared` 25, `@erp/api` 288, `@erp/web` 99, compliance 24. Start with `HANDOFF.md`.

## Documentation

- [01 — System Overview](docs/architecture/01-system-overview.md)
- [02 — Platform Engines](docs/architecture/02-platform-engines.md)
- [03 — Inventory & Accounting Ledgers](docs/architecture/03-inventory-and-accounting-ledgers.md)
- [04 — Database ERD Reference](docs/architecture/04-database-erd-reference.md)
- [05 — Building the Remaining 40%](docs/architecture/05-building-the-remaining-40-percent.md)
- [M7 Tier 5 Hardening](docs/handoff/M7_TIER5_HARDENING.md) · [HANDOFF](HANDOFF.md) · [Test runbook](docs/handoff/TEST_READY.md)
