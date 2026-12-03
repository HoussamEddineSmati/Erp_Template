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
- Keep root `.npmrc` (`shamefully-hoist=true`).

## 6. Verification Gate Before Merging Changes
Run with `NEXT_TELEMETRY_DISABLED=1`:
- `pnpm -r typecheck`
- `pnpm --filter @erp/shared test`
- `pnpm --filter @erp/api test`
- `pnpm --filter @erp/web test`
- `pnpm build`
- `pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/`
