# Adversarial Challenge Report — Milestone M3 (`apps/api` Master Data, Inventory & Accounting Ledgers `F16–F18`)

**Handoff Type:** Hard (Challenge Complete)  
**Agent:** `teamwork_challenger_m3_r1_gen2`  
**Parent:** `e742c4f8-8222-40d4-aef3-7498a455b0db`  
**Working Directory:** `f:\Freelance\ERP_Systems` (read-only; untouched)  
**State Folder:** `C:\Users\houss\.gemini\antigravity\scratch\teamwork\28b1052f-c542-4d50-b1c3-f4472d8d880c\.agents\teamwork\teamwork_challenger_m3_r1_gen2`

---

## 1. Observation

Executed 5 isolated adversarial probe suites (13 total tests) in a temporary probe directory (`%TEMP%\teamwork_probe_1a9895fba87d4cdcae0acb72c01108a9`, removed prior to handoff) via `pnpm --filter @erp/api exec vitest run --config ".../vitest.probe.mts"` (`5 passed (5)`, `13 passed (13)`). Directly inspected source files across `apps/api/src/modules/domains/{ledger-domains.module.ts,master-data/*,inventory/*,accounting/*}`, `apps/api/src/modules/core/*`, `packages/database/src/seed.ts`, `packages/shared/src/**`, and `tests/e2e/tier{1,2,3,4}-*/**`.

### Observed Passing Contracts & Invariants
1. **NestJS DI & Route Wiring (`probe-01-di-wiring.spec.ts`, `probe-05-real-core-di.spec.ts`):**
   - `LedgerDomainsModule` (`MasterDataModule`, `InventoryModule`, `AccountingModule`) compiles and initializes cleanly (`app.init()` + `app.listen(0)`) both with mocked Drizzle + Core providers and with the real `CoreModule` + `JwtModule` + `APP_GUARD` (`JwtAuthGuard`, `PermissionsGuard`, `ScopeGuard`), exporting `MasterDataService`, `WarehousesService`, `StockLedgerService`, `AccountsService`, `AccountingConfigService`, `PostingEngineService`, and `AccountingReportsService`.
   - Live HTTP requests to the booted NestJS app returned HTTP `405` on `PATCH /accounting/journals/:id` and `DELETE /accounting/journals/:id` (`accounting.controller.ts:224-238`).
2. **Master Data Math, Cycles & Escaping (`probe-02-master-data.spec.ts`):**
   - `convertToBaseQty` (`master-data.service.ts:1598-1675`) handles zero/negative quantities (`-2.500000` BOX @ `100.0000` -> `-30.000000` PCS @ `8.3333`), high-precision `1/3` inverse rounding (`10.000000` -> `3.333333`, `conversionFactor: '0.333333'`, `baseUnitCost: '30.0000'`), and throws `UnprocessableEntityException` (`422`) on unmapped UoMs.
   - `updateCategory` (`master-data.service.ts:473-500`) rejects 3-hop ancestor cycles `A -> B -> C -> A` with `422`.
   - `createPriceListSchema` (`master-data.dto.ts:97-118`) rejects `validTo < validFrom` (`400`).
   - `escapeLikePattern` (`master-data.service.ts:67-69`) escapes `%`, `_`, `\` to `%100\%\_\\test%` in parameterized Drizzle `sql` fragments.
3. **Inventory MWA, Lock Ordering & Transfers (`probe-03-inventory.spec.ts`):**
   - Fractional MWA (`1 @ 30.0000` + `2 @ 35.0000` -> `qtyOnHand = '3.000000'`, `totalValue = '100.0000'`, `avgUnitCost = '33.3333'`), full-depletion transfer (`fromWh` -> `0.000000` / `0.0000` / `0.0000`, `toWh` -> `3.000000` / `100.0000` / `33.3333`), `STOCK_TRANSFER` reversal, and `ConflictException` (`409`) when reversing a reversal voucher all passed.
   - `preLockBalances` (`stock-ledger.service.ts:171-185`) acquired all 6 `(warehouseId, itemId)` `FOR UPDATE` locks in ascending lexicographical order on a multi-line unsorted transfer.
4. **Accounting Posting Engine & Reports (`probe-04-accounting-reports.spec.ts`):**
   - `PostingEngineService.postEntry` (`posting-engine.service.ts:177-462`) rejects multi-currency rounding drift (`2 * roundMoney(10 * 3.751234) = 75.0246` vs `roundMoney(20 * 3.751234) = 75.0247`) with `422` without consuming sequence numbers, enforces `partnerId` when `acc.subType === 'PAYABLE'` even if `requiresPartner === false` (`422`), and rejects foreign `partnerId` (`404`).
   - `AccountingReportsService.getGeneralLedger` (`accounting-reports.service.ts:192-375`) handles `fromDate`/`toDate` aliases and computes `CREDIT`-normal running balances (`500.0000` Cr then `125.0000` Dr -> `375.0000`).

### Observed Failures & Vulnerabilities (Reproduced Empirically)
1. **[HIGH] E2E `f16-master-data` Contract Failure (`MasterDataService.createItem` × `CustomFieldsService.validateCustomData`):**
   - `apps/api/src/modules/domains/master-data/master-data.service.ts:694-700`:
     `const validatedCustomData = await this.customFieldsService.validateCustomData(tx, ctx.companyId, 'item', dto.customData ?? {});`
   - `apps/api/src/modules/core/custom-fields/custom-fields.service.ts:219-226`:
     Rejects any key in `customData` absent from `custom_field_definitions` (`Unknown or inactive custom field '${key}' for entityType '${entityType}'`) with `400 BadRequestException`.
   - `packages/database/src/seed.ts`: seeds **0** `custom_field_definitions` rows (checked via `Select-String` across `packages/**/*.ts`).
   - `tests/e2e/tier1-domains/f16-master-data.test.ts:199,218`: calls `POST /master-data/items` with `customData: { warrantyMonths: 24, manufacturer: 'NetCo' }` and `customData: { slaHours: 4 }` without first creating custom field definitions.
   - **Probe Output (`probe-02-master-data.spec.ts` test 5):** Calling `MasterDataService.createItem` wired to the real `CustomFieldsService` against an empty `custom_field_definitions` table threw `BadRequestException` (`✓ PROBE (E2E F16 Contract Bug): MasterDataService.createItem wired to real CustomFieldsService REJECTS E2E f16-master-data customData payload on fresh seeded DB`).
   - *(Related M7 observation: `tests/e2e/tier1-core/f13-custom-fields.test.ts:41-49` and `tests/e2e/tier2-core/f13-custom-fields.test.ts:15-26,41-52` create `isRequired: true` custom fields on `'item'` and `'partner'` without deactivating them afterwards.)*

2. **[MEDIUM] `StockLedgerService.reverseVoucher` Concurrency TOCTOU Double-Reversal (`apps/api/src/modules/domains/inventory/stock-ledger.service.ts:406-471`):**
   - `reverseVoucher` queries `stock_ledger_entries` (lines 407-417) and checks `existingReversals` (lines 432-447) **before** `preLockBalances` (lines 464-471) and **without** `FOR UPDATE` on the original `stock_ledger_entries` rows (contrast with `PostingEngineService.reverseEntry` at `posting-engine.service.ts:465-471`, which acquires `SELECT ... FROM journal_entries ... FOR UPDATE` before checking `status`).
   - **Probe Output (`probe-03-inventory.spec.ts` test 3):** Suspending Tx1 between `existingReversals` and `preLockBalances` while Tx2 executes `reverseVoucherEndpoint` for the same `STOCK_ADJUSTMENT` resulted in **2 reversal entries** created for the same original entry (`reversals.length === 2`) and double-crediting `stock_balances.qtyOnHand` to `'12.000000'` instead of `'10.000000'`.

3. **[MEDIUM] `MasterDataService` `BRANCH`/`OWN` Scope Bypass on `partners.branchId: null` (`apps/api/src/modules/domains/master-data/master-data.service.ts:976-1018, 1066-1081`):**
   - `updatePartner` line 1072 (`if (existing.branchId)`) skips `assertRecordScope` when `existing.branchId === null`, allowing `BRANCH`-scoped users (e.g., `SALES_USER`/`PURCHASING_USER`, who hold `master_data:partner:*`) to modify company-wide partners.
   - `updatePartner` line 1079 (`if (dto.branchId)`) skips `assertBranchAccess` when `dto.branchId === null`, allowing a `BRANCH`-scoped user to clear `branchId` to `null` on a branch-owned partner.
   - `createPartner` lines 977-984 & 1013-1018 allow a `BRANCH`-scoped user to pass explicit `branchId: null` (`resolvedBranchId = null`), creating company-wide partners outside their branch.
   - **Probe Output (`probe-02-master-data.spec.ts` test 3):** Confirmed a `BRANCH`-scoped context (`branchJedId`) succeeded in setting `branchId: null` on a Jeddah partner and mutating `nameEn` on a `branchId: null` partner.

4. **[LOW] `MasterDataService.resolveItemUnitPrice` Unscoped Explicit `priceListId` (`apps/api/src/modules/domains/master-data/master-data.service.ts:1689-1735`):**
   - When `input.priceListId` is provided, `resolveItemUnitPrice` queries `priceListItems` directly without checking `priceLists.companyId === input.companyId`, `priceLists.isActive === true`, or `priceLists.priceListType === input.priceListType`.
   - **Probe Output (`probe-02-master-data.spec.ts` test 4):** Passing a foreign-company/inactive `priceListId` returned `source: 'PRICE_LIST'`, `unitPrice: '1.0000'`.

---

## 2. Logic Chain

1. **Why F16 E2E Fails on a Fresh Seeded DB:** `CustomFieldsService.validateCustomData` strictly enforces a closed-world schema (`custom_field_definitions` must define every key present in `customData`), as verified by `apps/api/src/__tests__/custom-fields.spec.ts:176-181`. Because `MasterDataService.createItem` routes `dto.customData ?? {}` through `CustomFieldsService.validateCustomData(..., 'item', ...)` while `seed.ts` seeds no `custom_field_definitions` and `tests/e2e/tier1-domains/f16-master-data.test.ts:199,218` sends `{ warrantyMonths: 24, manufacturer: 'NetCo' }` and `{ slaHours: 4 }`, live E2E execution of F16 will fail with HTTP `400`.
2. **Why `StockLedgerService.reverseVoucher` Has a Double-Reversal Race:** Under PostgreSQL `READ COMMITTED`, two concurrent transactions calling `reverseVoucher` both complete the unlocked `SELECT` on `existingReversals` before either acquires the `stock_balances` `FOR UPDATE` lock in `preLockBalances`. Since `existingReversals` is never re-checked after acquiring row locks (and `stock_ledger_entries` rows are not locked `FOR UPDATE`), both transactions commit contra-entries.
3. **Why `BRANCH` Scope Leaks on `partners`:** Truthy checks `if (existing.branchId)` and `if (dto.branchId)` treat `null` identically to `undefined`/unconstrained, allowing `BRANCH`-scoped users with `master_data:partner:*` to clear `branchId` to `null` or edit/create `branchId: null` records.
4. **Why DI & Ledger Math Are Otherwise Sound:** All NestJS DI tokens, route bindings, `405` journal immutability handlers, `decimal.js` MWA/FX math, sorted `(warehouseId, itemId)` lock ordering, fiscal period gating, and trial balance/GL computations passed every probe.

---

## 3. Caveats

1. **Offline Database/Redis Environment:** PostgreSQL 16 and Redis 7 were not running during M3, so live SQL execution, `drizzle-kit push`, PostgreSQL `CHECK`/`UNIQUE` constraints, real multi-connection `FOR UPDATE` lock blocking, and full HTTP E2E runs (`tests/e2e/tier{1,2}-domains/f16*..f18*`) were verified via source inspection and isolated Vitest/NestJS harnesses with simulated DB executors rather than live PostgreSQL.
2. **Non-Blocking Minor Observations:**
   - `PostingEngineService.reverseEntry` (`posting-engine.service.ts:481-488`) rejects reversing an already `REVERSED` entry (`409`), but does not forbid reversing a contra-reversal entry itself (`original.reversal_of_entry_id !== null`) — unlike `StockLedgerService.reverseVoucher` (`stock-ledger.service.ts:425`), which explicitly blocks reversing a reversal voucher.
   - `AccountsService.updateAccount` (`accounts.service.ts:187-201`) prevents mutating `code`, `accountType`, `normalBalance`, `isGroup`, or `isActive=false` on `isSystem` accounts, though it does not guard `requiresPartner` (mitigated at posting time because Gate 6 also checks `subType === 'RECEIVABLE' || subType === 'PAYABLE'`).
   - `CustomFieldsService` E2E tests (`f13-custom-fields.test.ts`) leave `isRequired: true` definitions active for `'item'` and `'partner'` in shared DB runs, which will interact with `MasterDataService.createItem`/`createPartner` in M7 if tests share one DB without cleanup.

---

## 4. Conclusion

**`ISSUES_FOUND`** — While NestJS DI wiring, route bindings, `405` journal immutability, `decimal.js` MWA/FX calculations, sorted `preLockBalances` lock ordering, fiscal period checks, and Trial Balance/GL reporting invariants are solid, empirical adversarial probing reproduced **1 High E2E contract failure**, **2 Medium bugs**, and **1 Low helper gap**:

1. **[HIGH — Blocking M7 E2E] `MasterDataService.createItem` × `CustomFieldsService.validateCustomData` (`apps/api/src/modules/domains/master-data/master-data.service.ts:694-700`):** Rejects `tests/e2e/tier1-domains/f16-master-data.test.ts:199,218` (`customData: { warrantyMonths: 24, manufacturer: 'NetCo' }`, `{ slaHours: 4 }`) with HTTP `400` because `custom_field_definitions` is empty in `seed.ts` and `CustomFieldsService` rejects undeclared keys. **Recommended Fix:** Coordinate M3/Core/E2E contract (either skip strict unknown-key rejection when no definitions exist / seed the item custom fields / align E2E `f16` to create definitions first like `tier3-pairwise/04`).
2. **[MEDIUM] `StockLedgerService.reverseVoucher` Concurrent Double-Reversal TOCTOU (`apps/api/src/modules/domains/inventory/stock-ledger.service.ts:406-471`):** Lacks `FOR UPDATE` on original `stock_ledger_entries` rows and does not re-check `existingReversals` after `preLockBalances`. **Recommended Fix:** Lock original `stock_ledger_entries` rows with `FOR UPDATE` first (and/or re-verify `existingReversals` after acquiring `preLockBalances`, plus consider a partial unique index on `reversal_of_entry_id` where `reversal_of_entry_id IS NOT NULL`).
3. **[MEDIUM] Partner `BRANCH` Scope Bypass via `branchId: null` (`apps/api/src/modules/domains/master-data/master-data.service.ts:976-1018, 1066-1081`):** `BRANCH`-scoped users can create `branchId: null` partners, clear `branchId` to `null` via `PATCH`, and modify existing `branchId: null` partners. **Recommended Fix:** Disallow `BRANCH`/`OWN`-scoped users from setting `branchId: null` or mutating `branchId === null` partners (require `COMPANY`/`ALL` scope for company-wide partners).
4. **[LOW] `resolveItemUnitPrice` Explicit `priceListId` Scope (`apps/api/src/modules/domains/master-data/master-data.service.ts:1689-1735`):** Validate `priceLists` header (`companyId`, `isActive`, `priceListType`) when `input.priceListId` is provided.

---

## 5. Verification Method

1. **Existing Unit & Compliance Suites (in `f:\Freelance\ERP_Systems`):**
   - `pnpm --filter @erp/api test`
   - `pnpm test:e2e -- compliance/01-r5-privacy-no-google.test.ts compliance/05-60-40-dependency-boundary.test.ts`
2. **Adversarial Reproduction Checks:**
   - **F16 `createItem` × `CustomFieldsService`:** Instantiate `MasterDataService` with real `CustomFieldsService` (empty `custom_field_definitions`) and call `createItem` with `{ warrantyMonths: 24, manufacturer: 'NetCo' }` -> observe `BadRequestException` (`Unknown or inactive custom field 'warrantyMonths' for entityType 'item'`).
   - **`StockLedgerService.reverseVoucher` TOCTOU:** Interleave two `reverseVoucher` calls between the `existingReversals` query (`stock-ledger.service.ts:432`) and `preLockBalances` (`stock-ledger.service.ts:464`) -> observe 2 reversal entries created for the same `voucherId`.
   - **Partner `BRANCH` Scope Bypass:** Call `MasterDataService.updatePartner` as a `BRANCH`-scoped context with `{ branchId: null }` on a branch-owned partner, or update a `branchId: null` partner -> observe mutation succeeds instead of `ForbiddenException`.
3. **Invalidation Conditions:** Any fix to `MasterDataService`/`CustomFieldsService`/E2E `f16` that allows `f16-master-data.test.ts:199,218` to succeed with `201`, serialization/locking of `reverseVoucher` preventing concurrent double-reversals, and enforcement of `COMPANY`/`ALL` scope for `partners.branchId === null` mutations invalidates these findings and warrants re-verification.
