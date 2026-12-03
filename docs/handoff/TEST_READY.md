# E2E Test Suite Ready

## Test Runner
- **Full Suite Command (Hybrid — offline-safe when unbuilt/offline)**:
  ```powershell
  pnpm exec vitest run --config tests/e2e/vitest.config.ts
  ```
- **Strict Full-App Gate Command (M7 Final Milestone — zero skips allowed; requires live API, Web, and PostgreSQL)**:
  ```powershell
  $env:ERP_REQUIRE_FULL_APP="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts
  ```
- **Targeted Compliance Command**:
  ```powershell
  pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/
  ```
- **Strict M1 Gate Command**:
  ```powershell
  $env:ERP_REQUIRE_M1="1"; pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/01 compliance/03 compliance/04 tier1-core/f03 tier1-core/f04 tier1-core/f06 tier2-core/f03 tier2-core/f04 tier2-core/f06
  ```
- **Expected**: All tests pass with exit code `0` (`0` failed; under `ERP_REQUIRE_FULL_APP=1` with live API/Web/DB, `0` skipped and `345` passed).
- **Pre-Publication Verification**:
  - `pnpm exec vitest run --config tests/e2e/vitest.config.ts`: exit `0` (`40 passed | 33 skipped (73)` files, `104 passed | 241 skipped (345)` tests).
  - `pnpm exec vitest run --config tests/e2e/vitest.config.ts compliance/`: exit `0` (`5 passed (5)` files, `23 passed (23)` tests).
  - `ERP_REQUIRE_M1=1`: exit `0` (`9 passed (9)` files, `47 passed | 2 skipped (49)` tests).
  - `ERP_REQUIRE_FULL_APP=1` (offline check): `0` silent skips (`104 passed | 241 failed | 0 skipped (345)`).
  - Strict `tsc --noEmit` across all `81` `.ts` files in `tests/e2e/**`: exit `0` (`0` errors).

## Coverage Summary
| Tier | Files | Count | Floor | Description |
|---|---:|---:|---:|---|
| Compliance (`compliance/`) | 5 | 23 | >= 15 | R5 privacy/no-Google, logical Tailwind RTL, Drizzle `NUMERIC(19,4)`/`(19,6)` precision, 5 architecture docs, 60/40 dependency boundaries |
| 1. Feature Coverage (`tier1-core/`, `tier1-domains/`) | 22 | 132 | >= 125 (`5 * 25`) | Category-Partition happy-path tests across `F1`–`F25` (`62` core + `70` domains) |
| 2. Boundary & Corner (`tier2-core/`, `tier2-domains/`) | 22 | 132 | >= 125 (`5 * 25`) | BVA, max precision, closed period, group account, missing partner, unbalanced journal, negative stock, double reversal, ScopeGuard rejections (`62` core + `70` domains) |
| 3. Cross-Feature Pairwise (`tier3-pairwise/`) | 10 | 30 | >= 25 (`1 * 25`) | Full O2C, full P2P, multi-branch sequence + transfer, vertical hook + custom fields + posting, EN/AR print + ZATCA QR, IAM + Scope + Audit, FX + GL, UoM + Price List, Attachments + Workflow, Web RTL + Auth |
| 4. Real-World Application (`tier4-scenarios/`) | 14 | 28 | >= 13 (`ceil(25/2)`) | 14 Saudi/MENA SME multi-branch commercial, partial delivery/payment, FX, Trial Balance/contra-reversal, 60/40 vertical extension, MWA progression, approval routing, and RTL print workloads |
| **Tiers 1–4 Subtotal** | **68** | **322** | **>= 288** | Exceeds `11 * N + max(5, ceil(N/2))` (`288`) threshold |
| **Grand Total** | **73** | **345** | — | **`81` `.ts` files total** (`73` `*.test.ts` + `vitest.config.ts` + `5` helpers + `domain-rtl-scanner.ts` + `_scenario-helpers.ts`) |

## Feature Checklist
| Feature | Tier 1 | Tier 2 | Tier 3 | Tier 4 |
|---------|:------:|:------:|:------:|:------:|
| F1. Architecture Docs (R1) | ✓ (`compliance/04`, 5) | ✓ (`compliance/04`) | ✓ | ✓ |
| F2. Monorepo Root & Tooling (R2/R5) | ✓ (`compliance/01`, 5) | ✓ (`compliance/01`) | ✓ | ✓ |
| F3. `@erp/shared` Money Math | 6 | 6 | ✓ | ✓ |
| F4. `@erp/shared` Lifecycle, RBAC, QR, DTOs, i18n | 5 | 5 | ✓ | ✓ |
| F5. `@erp/database` 7 Drizzle Schemas & Migrations | ✓ (`compliance/03`, 5) | ✓ (`compliance/03`) | ✓ | ✓ |
| F6. `@erp/database` Deterministic Seeders | 6 | 6 | ✓ | ✓ |
| F7. `apps/api` Bootstrap & Common | 5 | 5 | ✓ | ✓ |
| F8. `modules/core/iam` | 5 | 5 | ✓ | ✓ |
| F9. `modules/core/org` | 5 | 5 | ✓ | ✓ |
| F10. `modules/core/sequences` | 5 | 5 | ✓ | ✓ |
| F11. `modules/core/workflow` | 5 | 5 | ✓ | ✓ |
| F12. `modules/core/audit` | 5 | 5 | ✓ | ✓ |
| F13. `modules/core/custom-fields` | 5 | 5 | ✓ | ✓ |
| F14. `modules/core/attachments` & `notifications` | 5 | 5 | ✓ | ✓ |
| F15. `modules/core/printing` | 5 | 5 | ✓ | ✓ |
| F16. `modules/domains/master-data` | 7 | 7 | ✓ | ✓ |
| F17. `modules/domains/inventory` | 7 | 7 | ✓ | ✓ |
| F18. `modules/domains/accounting` | 7 | 7 | ✓ | ✓ |
| F19. `modules/domains/sales` (O2C) | 7 | 7 | ✓ | ✓ |
| F20. `modules/domains/purchasing` (P2P) | 7 | 7 | ✓ | ✓ |
| F21. `modules/domains/treasury` | 7 | 7 | ✓ | ✓ |
| F22. `modules/verticals` (60/40 Extension Slot) | 7 | 7 | ✓ | ✓ |
| F23. `apps/web` Shell, RTL & Compliance | 7 | 7 | ✓ | ✓ |
| F24. `apps/web` Reusable ERP UI Kit | 7 | 7 | ✓ | ✓ |
| F25. `apps/web` Feature Pages | 7 | 7 | ✓ | ✓ |

## Integration Notes for M7 (Final Milestone)
1. **Live Services Required**: Under `ERP_REQUIRE_FULL_APP=1`, tests expect PostgreSQL (`DATABASE_URL`), NestJS API (`ERP_API_URL`, default `http://127.0.0.1:4000`), and Next.js Web (`ERP_WEB_URL`, default `http://127.0.0.1:3000`) to be running and seeded.
2. **RBAC Seed Alignment Note**: `packages/database/src/seed.ts:330-339` grants `FINANCE_MANAGER` `purchasing:bill:*` rather than `purchasing:order:approve` (`f20-purchasing-p2p.test.ts`, `s01`, `s14`). When M4 `PurchasingController` lands, ensure PO approval aligns with seeded roles or adjust M7 test/controller contract during M7 Phase 1.
3. **M3/M4/M6 Endpoint & Page Alignment**: M3 (`master-data`, `inventory`, `accounting`), M4 (`sales`, `purchasing`, `treasury`, `sample-vertical`), and M6 (`apps/web` feature pages) were not yet built when this opaque-box suite was authored; verify exact REST paths and page routes during M7 Phase 1.
