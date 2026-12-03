# Verticals (`apps/api/src/modules/verticals`) — 60/40 Extension Slot

## 1. The 60/40 Dependency Contract

The ERP baseline provides **60% horizontal capabilities** inside:
- `apps/api/src/modules/core/*` — Platform Core (`iam`, `org`, `sequences`, `workflow`, `audit`, `custom-fields`, `attachments`, `notifications`, `printing`)
- `apps/api/src/modules/domains/*` — Horizontal Ledgers & Commercial Flows (`master-data`, `inventory`, `accounting`, `sales`, `purchasing`, `treasury`)

Client-specific workflows and industry extensions (**the remaining 40%**) MUST live exclusively under:

```text
apps/api/src/modules/verticals/<client-vertical>/
```

### Unidirectional Dependency Rule
- `modules/verticals/*` MAY import public services from `@Global()` `CoreModule` and `LedgerDomainsModule` / `CommercialDomainsModule`, as well as `@erp/database` and `@erp/shared`.
- `modules/core/*` MUST NEVER import `modules/domains/*` or `modules/verticals/*`.
- `modules/domains/*` MUST NEVER import `modules/verticals/*`.

---

## 2. Prohibited Direct Mutations

Vertical modules MUST NEVER execute raw SQL or Drizzle `.insert()`, `.update()`, or `.delete()` against core ledger or sequence tables:
- `journal_entries` (`journalEntries`) — post and reverse exclusively via `PostingEngineService`
- `journal_entry_lines` (`journalEntryLines`) — managed exclusively by `PostingEngineService`
- `stock_ledger_entries` (`stockLedgerEntries`) — mutate exclusively via `StockLedgerService`
- `stock_balances` (`stockBalances`) — mutated exclusively by `StockLedgerService` under `FOR UPDATE` locks
- `document_sequences` (`documentSequences`) — provision and allocate exclusively via `SequenceService.ensureSequence(...)` and `SequenceService.nextValue(...)`

All monetary, quantity, and FX rate calculations MUST use `decimal.js` helpers from `@erp/shared` (`toDecimal`, `roundMoney`, `roundQty`, `addMoney`, `subMoney`, `mulMoney`) — never JavaScript `number` arithmetic.

---

## 3. The 5 Official Extension Mechanisms

| # | Mechanism | API & Purpose |
|---|---|---|
| 1 | **`custom_data JSONB` + `CustomFieldsService`** | Attach client-specific metadata to core or vertical documents (`partners`, `items`, `sales_documents`, `purchase_documents`, `payment_entries`, `journal_entries`, `job_order`) and validate via `CustomFieldsService.validateCustomData(tx, companyId, entityType, customData, { allowUnknownKeys: true })`. |
| 2 | **`WorkflowService.registerHook(docType, hook)`** | Subscribe to `onBeforeTransition`, `onAfterPost`, and `onAfterReverse` for core or vertical `docType`s inside `OnModuleInit` without modifying `modules/domains/*`. |
| 3 | **`SequenceService.ensureSequence` + `SequenceService.nextValue`** | Register branch-scoped fiscal sequences (e.g. `JOB`) and allocate gapless `{PREFIX}-{BRANCH}-{YYYY}-{SEQ:5}` document numbers inside `withTransaction`. |
| 4 | **`StockLedgerService.preLockBalances` / `recordMovement` / `reverseVoucher`** | Consume or receive stock with `FOR UPDATE` balance locking, negative-stock rejection, and Moving Weighted Average valuation. |
| 5 | **`PostingEngineService.postEntry` / `reverseEntry`** | Post balanced double-entry GL journals (`SUM(baseDebit) === SUM(baseCredit)`) with open fiscal period, active leaf account, and AR/AP partner checks. |

---

## 4. Vertical Schema & Table Conventions (`v_*`)

- Prefix every vertical table with `v_<vertical>_*` (for example `v_sample_job_orders`, `v_sample_job_parts`).
- Keep core canonical schemas in `packages/database/src/schema/` untouched; define vertical Drizzle tables in `<vertical>.schema.ts` inside `apps/api/src/modules/verticals/<vertical>/`, importing column builders from `@erp/database`.
- Every vertical table MUST include:
  - `company_id` (`uuid`, FK -> `companies.id`, `onDelete: 'restrict'`)
  - `branch_id` (`uuid`, FK -> `branches.id`, `onDelete: 'restrict'`) (or parent FK with `company_id`/`branch_id` on the header)
  - `NUMERIC(19, 4)` (`numeric('...', { precision: 19, scale: 4 })`) for monetary columns
  - `NUMERIC(19, 6)` (`numeric('...', { precision: 19, scale: 6 })`) for quantity and rate columns
  - Zero float column types (`real`, `doublePrecision`, `float4`, `float8`).

---

## 5. Reference Implementation: `sample-vertical` (Service Job Orders)

`apps/api/src/modules/verticals/sample-vertical/` demonstrates all 5 extension mechanisms together:

- **Tables**: `v_sample_job_orders` and `v_sample_job_parts`
- **Workflow Hook**: Registers `WorkflowService.registerHook('SALES_INVOICE', ...)` on `OnModuleInit` to validate optional `customData.projectRef` / `customData.jobOrderId` and emit `AuditService.log` entries on post/reverse without disrupting standard sales invoices.
- **Endpoints** (under `/api/v1/verticals/sample/job-orders`, guarded by `JwtAuthGuard`, `PermissionsGuard`, `ScopeGuard`):
  - `GET /verticals/sample/job-orders` (`verticals:job_order:read`) — tenant/branch/own scoped paginated list
  - `GET /verticals/sample/job-orders/:id` (`verticals:job_order:read`) — scoped single job order with parts
  - `POST /verticals/sample/job-orders` (`verticals:job_order:create`) — allocates `JOB` sequence, validates `customData` (`entityType: 'job_order'`), writes `DRAFT` job order & audit log
  - `POST /verticals/sample/job-orders/:id/complete` (`verticals:job_order:complete`) — atomic transaction consuming spare parts via `StockLedgerService`, posting balanced COGS/Inventory + AR/Revenue GL via `PostingEngineService`, transitioning workflow to `POSTED`, and writing audit log
  - `POST /verticals/sample/job-orders/:id/reverse` (`verticals:job_order:reverse`) — atomic transaction reversing GL (`PostingEngineService.reverseEntry`), reversing stock (`StockLedgerService.reverseVoucher`), transitioning workflow to `REVERSED`, and writing audit log
