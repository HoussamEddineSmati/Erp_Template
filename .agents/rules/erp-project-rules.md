---
trigger: always_on
---

# ERP Template Workspace Rules (Shared Team Contract)

Always read `HANDOFF.md` and `docs/handoff/PROJECT.md` before planning or editing code in this repository.

## 1. Architecture & 60/40 Dependency Boundary
- Modular Monolith (`apps/api` NestJS 11) + Next.js 15 App Router (`apps/web`) + `@erp/shared` + `@erp/database` (PostgreSQL 16 + Drizzle ORM).
- **Strict 60/40 import rules**:
  - `apps/api/src/modules/core/*` NEVER imports `modules/domains/*` or `modules/verticals/*`.
  - `apps/api/src/modules/domains/*` NEVER imports `modules/verticals/*`.
  - Client-specific vertical code belongs exclusively in `apps/api/src/modules/verticals/*`.

## 2. Ledger & Financial Precision Invariants
- Posted `journal_entries`, `journal_entry_lines`, and `stock_ledger_entries` are **append-only and immutable**. Cancellations MUST post contra-reversal entries (`REVERSED`), never `UPDATE` or `DELETE`.
- Never use IEEE-754 JavaScript `number` arithmetic for money, quantities, or FX/tax rates; use `decimal.js` helpers from `@erp/shared` (`money.ts`).
- Database column precision: `NUMERIC(19, 4)` for all monetary columns, `NUMERIC(19, 6)` for quantities and FX/tax rates.

## 3. Privacy, Zero-Telemetry & Self-Hosted Compliance
- Always keep `NEXT_TELEMETRY_DISABLED=1`.
- Also keep `TURBO_TELEMETRY_DISABLED=1` and `DO_NOT_TRACK=1`.
- **Prohibited**: `next/font/google`, Google Fonts CDN (`fonts.googleapis.com`, `fonts.gstatic.com`), Google APIs/SDKs, or any third-party analytics/telemetry. Use local/system fonts, self-hosted JWT auth, and local FS / S3-compatible MinIO storage abstractions only.

## 4. Bilingual EN/AR & RTL Standards (`apps/web`)
- Support `/en` (`dir="ltr"`) and `/ar` (`dir="rtl"`).
- Use Tailwind CSS **logical properties only**: `ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `text-end`. Do NOT use physical `ml-*`, `mr-*`, `pl-*`, `pr-*`, `text-left`, `text-right`.
- Reuse the M5 UI Kit (`apps/web/src/components/erp/*`, `apps/web/src/components/print/InvoicePrintTemplate.tsx`) and `apps/web/src/lib/{api-client,auth,i18n}.ts`.

## 5. Locked Toolchain Pins (Do Not Upgrade)
- `typescript@~5.9.3` (TS 7 breaks `@nestjs/cli`)
- `zod@^3.25.76` (pin v3, do not upgrade to v4)
- `tailwindcss@^3.4.19`
- `drizzle-orm@^0.45.4` / `drizzle-kit@^0.31.11`
- `next@^15.5.29`
- Runtime requirements: Node `>=24`, pnpm `>=11.7.0`. pnpm 11 reads only registry/auth settings from `.npmrc` (the old `shamefully-hoist` pin was ignored and removed); workspace settings (`allowBuilds`) live in `pnpm-workspace.yaml`.

## 6. Security, Ledger & Operations Rules (Tier 5 / M7)
- The API is production-strict by default (`apps/api/src/common/config/env.ts`): never add hard-coded secrets/fallbacks; only `NODE_ENV=development|test` (or `ALLOW_INSECURE_DEV_SECRETS=1`) may use dev placeholders. Local runs use `pnpm --filter @erp/api start:dev-local` (or `dev`); `start` forces production. Do not export `NODE_ENV=development` when running `pnpm build`.
- After every `db:push` / `db:migrate` run `pnpm db:harden` (append-only triggers + `credited_amount` backfill; idempotent). Use `db:push`, never mix it with `db:migrate`. Existing DBs: `db:push` + `db:seed` + `db:harden`.
- Respect the global lock order in `docs/architecture/03-inventory-and-accounting-ledgers.md` section 6 in every posting/reversal flow (documents -> period -> stock balances -> counters -> journal counter last). Document-owned journals/vouchers are reversed through their document; the generic endpoints only handle manual journals and stand-alone adjustment/transfer vouchers.
- Manual journals on AR/AP/Inventory/GRNI control accounts need `accounting:journal:post_control`. Reversal vouchers use the `STKR` series.
- Add any new runtime env var to `.env.example`, `turbo.json` `globalPassThroughEnv` and (if validated) `env.ts`.
- Known deferred items (do not "fix" silently; see `docs/handoff/M7_TIER5_HARDENING.md` section 5): segregation of duties, posting-date override bounds, draft-number gaps, credit/debit of fully paid documents, CSP `'unsafe-inline'`, in-memory throttler.

## 7. Verification Gate Before Merging Changes
Run with `NEXT_TELEMETRY_DISABLED=1`:
- `pnpm -r typecheck` (0 errors)
- `pnpm --filter @erp/shared test` (25)
- `pnpm --filter @erp/api test` (288)
- `pnpm --filter @erp/web test` (99)
- `pnpm build`
- `pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/` (24)
- For changes touching the API/DB/web behaviour: the full live gate on a FRESH database (`docs/handoff/TEST_READY.md`): `ERP_REQUIRE_FULL_APP=1` -> 84 files / 407 tests, 0 skipped.
