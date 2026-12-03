# 05 — Building the Remaining 40% (Extension Contract)

## 1. The 60/40 Boundary Contract

The ERP baseline delivers **60% universal horizontal capabilities** in `apps/api/src/modules/core/*` and `apps/api/src/modules/domains/*`. Client-specific business processes—such as manufacturing routing, clinic appointments, fleet maintenance, construction progress billing, or custom approval policies—constitute the **remaining 40%** and live strictly inside:

```text
apps/api/src/modules/verticals/<client-vertical>/
```

Paired with frontend routes/components in `apps/web` that reuse the shared ERP UI Kit (`ErpShell`, `DocumentPageShell`, `EditableLinesGrid`, `CustomFieldsSection`, `AuditTimelineDrawer`).

---

## 2. Forbidden Patterns (Hard Architectural Rules)

1. **NEVER import `modules/verticals/*` from `modules/core/*` or `modules/domains/*`.** Dependencies are strictly unidirectional (`verticals -> domains & core -> database & shared`).
2. **NEVER fork or mutate core ledger tables directly.** Verticals must NEVER execute raw `INSERT`/`UPDATE`/`DELETE` on `journal_entries`, `journal_entry_lines`, `stock_ledger_entries`, `stock_balances`, or `document_sequences`.
3. **NEVER use JavaScript `number` (`+`, `-`, `*`, `/`) for money, quantities, or FX rates.** Always use `@erp/shared/money` (`decimal.js`) and `NUMERIC(19,4)` / `NUMERIC(19,6)` columns.
4. **NEVER bypass RBAC, `ScopeGuard`, or `AuditService`.** Every vertical controller endpoint must enforce `JwtAuthGuard`, `PermissionsGuard`, and `ScopeGuard`.

---

## 3. The 5 Official Extension Mechanisms

| # | Mechanism | How Verticals Integrate |
|---|---|---|
| 1 | **`custom_data JSONB` + `CustomFieldsService`** | Attach client-specific attributes (e.g., `vehicle_plate`, `project_code`, `lot_batch`) to `partners`, `items`, `sales_documents`, `purchase_documents`, `payment_entries`, or `journal_entries` without altering core tables. Validate inputs with `CustomFieldsService.validateCustomData(companyId, entityType, dto.customData)`. |
| 2 | **`WorkflowService.registerHook(docType, hook)`** | Intercept core or vertical document transitions (`onBeforeTransition`, `onAfterPost`, `onAfterReverse`) inside the active `tx`—for example, blocking Sales Invoice posting unless a vertical compliance check passes, or triggering a vertical work-order update when a Sales Order posts. |
| 3 | **`SequenceService.nextValue(tx, ...)`** | Register vertical document types (e.g., `JOB`, `WO`, `TRIP`) in `document_sequences` and allocate gapless branch-scoped fiscal numbers (`JOB-RYD-2026-00001`) atomically inside `tx`. |
| 4 | **`StockLedgerService.recordMovement(tx, ...)`** | Consume raw materials or receive finished goods from a vertical module (e.g., Production Issue / Output) through `StockLedgerService` so `FOR UPDATE` locking, negative-stock protection, and Moving Weighted Average valuation remain intact. |
| 5 | **`PostingEngineService.postEntry(tx, ...)`** | Post balanced vertical GL entries (e.g., Work-in-Progress capitalization or service revenue recognition) through `PostingEngineService` so open fiscal period, leaf account, AR/AP partner, and `SUM(debit) === SUM(credit)` invariants are enforced automatically. |

---

## 4. Adding Vertical Database Tables & NestJS Modules

### 4.1 Schema Naming & Precision Rules
- Prefix all client-specific tables with `v_<vertical>_*` (e.g., `v_service_job_orders`, `v_service_job_materials`) in a dedicated schema file (e.g., `packages/database/src/schema/vertical-<name>.schema.ts` or vertical module schema).
- Every vertical table MUST include:
  - `company_id` (`uuid`, FK -> `companies.id`, `onDelete: 'restrict'`)
  - `branch_id` (`uuid`, FK -> `branches.id`, `onDelete: 'restrict'`)
  - `NUMERIC(19, 4)` for all monetary fields and `NUMERIC(19, 6)` for all quantities/rates
  - `custom_data JSONB` where future sub-extensions are anticipated.

### 4.2 NestJS Module Registration
1. Create `apps/api/src/modules/verticals/<vertical-name>/<vertical-name>.module.ts`.
2. Import core/domain modules (`OrgModule`, `SequencesModule`, `WorkflowModule`, `AuditModule`, `InventoryModule`, `AccountingModule`) as needed.
3. Export the vertical module or register it inside `VerticalsModule` (`apps/api/src/modules/verticals/verticals.module.ts`), which is imported once by `AppModule`.

---

## 5. Frontend Extension Pattern (`apps/web`)

1. **Navigation & i18n:** Add vertical navigation labels and field keys to `@erp/shared/i18n` (`en.ts` and `ar.ts` — key parity enforced by `ErpDictionary` type and `i18n.spec.ts`).
2. **UI Kit Composition:** Build vertical pages under `apps/web/src/app/[locale]/(erp)/verticals/<name>/` using:
   - `ErpShell` (bilingual LTR/RTL layout & branch switcher)
   - `ErpDataTable` (paginated, searchable list views)
   - `DocumentPageShell` (header + lifecycle action bar `Submit / Approve / Reject / Post / Reverse`)
   - `EditableLinesGrid` (line-item calculations backed by `@erp/shared/money`)
   - `CustomFieldsSection` (dynamic rendering from `custom_field_definitions`)
   - `AuditTimelineDrawer` (read-only audit log drawer)
3. **CSS Compliance:** Use logical Tailwind classes exclusively (`ms-*`, `me-*`, `ps-*`, `pe-*`, `text-start`, `text-end`) and zero external Google fonts/CDNs.

---

## 6. End-to-End Walkthrough: Reference Vertical (`sample-vertical`)

The baseline includes a reference `sample-vertical` (**Service / Light Job Order**) demonstrating all 5 extension points in concert:

1. **Hook Registration (`OnModuleInit`):** Registers a `WorkflowService.registerHook('SALES_INVOICE', ...)` hook that enforces or logs vertical metadata (`custom_data.project_ref`) without modifying `modules/domains/sales`.
2. **Job Order Creation & Numbering:** Calls `SequenceService.nextValue(tx, { companyId, branchId, docType: 'JOB', date })` inside `withTransaction` to generate `JOB-RYD-2026-00001`.
3. **Material Issue on Completion:** Calls `StockLedgerService.recordMovement(tx, ...)` (`qtyDelta` negative) to deduct spare parts from the branch warehouse at MWA cost.
4. **GL Posting:** Calls `PostingEngineService.postEntry(tx, ...)` to post `Dr Cost of Service / Cr Inventory` in the open fiscal period.
5. **Audit Trail:** Records creation, completion, and reversal via `AuditService.log(tx, ...)` inside the same transaction.
