# 03 — Inventory & Double-Entry Accounting Ledgers

## 1. Append-Only Immutability Contract

Financial and inventory ledgers are **immutable systems of record**:

1. **Never Mutate or Delete Posted Ledger Rows:** Once inserted, `stock_ledger_entries`, `journal_entries`, and `journal_entry_lines` rows are never edited in place (financial amounts, quantities, accounts, dates, and partners are frozen) and never deleted.
2. **Contra-Reversals (`REVERSED`) Only:** Correcting a posted document requires posting an equal-and-opposite contra entry inside a single ACID transaction:
   - In Accounting: `PostingEngineService.reverseEntry(tx, ...)` creates a new `journal_entries` row with `reversal_of_entry_id = original.id` and swapped `debit`/`credit` (`base_debit`/`base_credit`) amounts, and updates only `original.status = 'REVERSED'` and `original.reversed_by_entry_id = contra.id`. Double-reversal of an already `REVERSED` entry is rejected.
   - In Inventory: `StockLedgerService.reverseVoucher(tx, ...)` posts inverse `qty_delta` movements (`is_reversal = true`, `reversal_of_entry_id = original.id`) and updates `stock_balances` under `SELECT ... FOR UPDATE`.

---

## 2. Inventory Ledger (`StockLedgerService`)

### 2.1 Tables
- `warehouses`: Branch-owned storage locations (`company_id`, `branch_id`, `code`).
- `stock_balances`: Materialized current quantity (`NUMERIC(19,6)`), Moving Weighted Average unit cost (`NUMERIC(19,4)`), and total stock value (`NUMERIC(19,4)`) keyed uniquely by `(company_id, warehouse_id, item_id)`.
- `stock_ledger_entries`: Append-only movement log recording `qty_delta`, `unit_cost`, `total_cost`, running `balance_qty`, running `balance_value`, and source voucher metadata.

### 2.2 `StockLedgerService.recordMovement(tx, input)` Pipeline

1. **Item Classification Check:** Skip ledger mutation for `SERVICE` items (`item_type = 'SERVICE'`). Enforce `STOCK` items only.
2. **UoM Conversion (`NUMERIC(19,6)`):** Convert movement `qty` to `base_qty` via `uom_conversions` (`base_qty = qty * conversion_factor`) using `decimal.js`.
3. **Deterministic Row Lock (`SELECT ... FOR UPDATE`):**
   - Ensure `(company_id, warehouse_id, item_id)` exists in `stock_balances` (`INSERT ... ON CONFLICT DO NOTHING`), then acquire `SELECT ... FOR UPDATE` on that `stock_balances` row.
   - When locking multiple items in one voucher (e.g., Delivery Note or Stock Transfer), sort by `(warehouse_id, item_id)` ascending before acquiring locks to eliminate PostgreSQL deadlocks.
4. **Negative-Stock Protection:**
   - Compute `newQty = currentQty + baseQtyDelta`.
   - If `newQty < 0` and neither `company.allow_negative_stock` nor `item.allow_negative_stock` is `true`, throw `InsufficientStockError` (`422 Unprocessable Entity`), rolling back `tx`.
5. **Moving Weighted Average (MWA) Valuation (`@erp/shared/money`):**
   - **Stock IN (`baseQtyDelta > 0`):**
     - `newTotalValue = currentTotalValue + (incomingQty * incomingUnitCost)`
     - `newAvgUnitCost = newQty > 0 ? roundMoney(newTotalValue / newQty) : '0.0000'`
     - `entryUnitCost = roundMoney(incomingUnitCost)`
     - `entryTotalCost = roundMoney(incomingQty * incomingUnitCost)`
   - **Stock OUT (`baseQtyDelta < 0`):**
     - Uses the locked `currentAvgUnitCost` as `entryUnitCost`.
     - `outQty = abs(baseQtyDelta)`
     - `entryTotalCost = roundMoney(outQty * currentAvgUnitCost)`
     - `newTotalValue = newQty === 0 ? '0.0000' : roundMoney(currentTotalValue - entryTotalCost)`
     - `newAvgUnitCost = newQty === 0 ? '0.0000' : currentAvgUnitCost`
6. **Persist Atomically:**
   - Insert immutable row into `stock_ledger_entries` with running `balance_qty` and `balance_value`.
   - Update `stock_balances` (`qty_on_hand`, `avg_unit_cost`, `total_value`, `updated_at`).

---

## 3. Double-Entry Accounting Engine (`PostingEngineService`)

### 3.1 Tables
- `currencies`, `exchange_rates` (`NUMERIC(19,6)`), `tax_rates` (`NUMERIC(19,6)`), `accounts` (hierarchical CoA with `is_group`, `requires_partner`, `normal_balance`), `journal_entries`, `journal_entry_lines`.

### 3.2 `PostingEngineService.postEntry(tx, input)` — 7-Gate Invariant Pipeline

Every GL posting (manual or automated from Sales, Purchasing, Inventory, Treasury, or Verticals) passes through all 7 gates inside `tx`:

1. **Line Structure Gate:** Requires `lines.length >= 2`. Each line must have non-negative `debit` and `credit` (`NUMERIC(19,4)`), with `debit` and `credit` mutually exclusive (`NOT (debit > 0 AND credit > 0)` and at least one `> 0`).
2. **Multi-Currency Base Conversion (`decimal.js`):**
   - For each line, `exchangeRate > 0` (`NUMERIC(19,6)`).
   - Compute `baseDebit = convertCurrency({ amount: debit, exchangeRate })` and `baseCredit = convertCurrency({ amount: credit, exchangeRate })`.
3. **Double-Entry Balance Gate (`assertBalanced`):**
   - Verify `SUM(baseDebit) === SUM(baseCredit)` to 4 decimal places (`difference === '0.0000'`). Reject imbalances with `UnbalancedJournalError` (`422`).
4. **Open Fiscal Period Gate:**
   - Resolve `fiscal_periods` for `(companyId, postingDate)`. Must exist and have `status === 'OPEN'`. Reject `CLOSED` or `LOCKED` periods (`ClosedFiscalPeriodError`).
5. **Active Leaf Account Gate:**
   - Load all referenced `accounts` scoped to `companyId`. Reject inactive accounts (`is_active = false`) and group/summary accounts (`is_group = true` -> `GroupAccountPostingError`).
6. **Control Account Partner Gate:**
   - Any line targeting an account with `requires_partner = true` (e.g., `1120 Accounts Receivable`, `2110 Accounts Payable`) MUST supply a valid `partnerId` belonging to `companyId`, or throw `MissingPartnerForControlAccountError`.
7. **Atomic Numbering, Insertion & Audit:**
   - Obtain gapless journal number `JE-{BRANCH}-{YYYY}-{SEQ:5}` via `SequenceService.nextValue(tx, ...)`.
   - Insert `journal_entries` (`status: 'POSTED'`, `totalDebit`, `totalCredit`) and `journal_entry_lines`.
   - Write `AuditService.log(tx, ...)` with `entityType: 'JOURNAL_ENTRY'`.

---

## 4. Standard Domain Accounting & Stock Posting Maps

| Commercial Event | Stock Impact (`StockLedgerService`) | GL Journal Entry (`PostingEngineService`) |
|---|---|---|
| **Goods Receipt (GRN)** | Stock **IN** (`+base_qty` @ PO unit cost, updates MWA) | Dr `1130 Inventory` / Cr `2120 GRNI` |
| **Supplier Bill** | None (when matched to GRN) or Stock IN (direct) | Dr `2120 GRNI` (or Expense/Inventory) + Dr `1140 VAT Input` / Cr `2110 Accounts Payable [Partner]` |
| **Delivery Note (DN)** | Stock **OUT** (`-base_qty` @ locked MWA cost) | Dr `5110 COGS` / Cr `1130 Inventory` |
| **Sales Invoice (SINV)** | None (if delivered via DN) or Stock OUT + COGS (direct invoice) | Dr `1120 Accounts Receivable [Partner]` / Cr `4110 Sales Revenue` + Cr `2130 VAT Output (15%)` |
| **Customer Receipt (`PAY`)** | None | Dr `1111/1112 Cash or Bank` / Cr `1120 Accounts Receivable [Partner]` |
| **Supplier Payment (`PAY`)** | None | Dr `2110 Accounts Payable [Partner]` / Cr `1111/1112 Cash or Bank` |
| **Stock Adjustment (`STKA`)** | Stock **IN** or **OUT** | Positive: Dr `1130 Inventory` / Cr `5120 Inventory Adjustment`; Negative: Dr `5120` / Cr `1130` |

---

## 5. Financial Reporting Queries

- **Trial Balance:** Aggregates `journal_entry_lines` joined with `journal_entries` (filtered by `company_id`, optional `branch_id`, `posting_date` range, excluding `REVERSED`? Note: because contra-reversals negate posted entries mathematically, summing all `POSTED` and `REVERSED` + their contra rows yields exact period activity, or filtering `status IN ('POSTED', 'REVERSED')` produces identical net balances when contra entries are present; closing/reversing pairs always net to `0.0000`). All totals are summed in PostgreSQL `NUMERIC(19,4)` and formatted via `decimal.js`.
- **General Ledger (GL) Statement:** Lists chronological `journal_entry_lines` per account (and optional `partner_id`) with opening balance (`posting_date < fromDate`), period debits/credits, and running balance.
