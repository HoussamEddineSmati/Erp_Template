# 03 — Inventory & Double-Entry Accounting Ledgers

## 1. Append-Only Immutability Contract

Financial and inventory ledgers are **immutable systems of record**:

1. **Never Mutate or Delete Posted Ledger Rows:** Once inserted, `stock_ledger_entries`, `journal_entries`, and `journal_entry_lines` rows are never edited in place (financial amounts, quantities, accounts, dates, and partners are frozen) and never deleted.
2. **Contra-Reversals (`REVERSED`) Only:** Correcting a posted document requires posting an equal-and-opposite contra entry inside a single ACID transaction:
   - In Accounting: `PostingEngineService.reverseEntry(tx, ...)` creates a new `journal_entries` row with `reversal_of_entry_id = original.id` and swapped `debit`/`credit` (`base_debit`/`base_credit`) amounts, and updates only `original.status = 'REVERSED'` and `original.reversed_by_entry_id = contra.id`. Double-reversal of an already `REVERSED` entry is rejected.
   - In Inventory: `StockLedgerService.reverseVoucher(tx, ...)` posts inverse `qty_delta` movements (`is_reversal = true`, `reversal_of_entry_id = original.id`) and updates `stock_balances` under `SELECT ... FOR UPDATE`. Reversal vouchers are numbered from the dedicated gapless **`STKR`** series (never from the reversed document's own series). Reversing a receipt that has since been (partly) consumed is rejected with 409 (resulting quantity or value would be negative); the reversal date may not precede the original posting date. Reversing a `STOCK_ADJUSTMENT` voucher also reverses its journal entry in the same transaction.
   - Ownership: a journal entry or stock voucher created by a source document (invoice, bill, payment, delivery/receipt, job order, stock adjustment's journal) is reversed through that document. The generic endpoints only accept manual journals (`ACCOUNTING`/`MANUAL_JOURNAL`) and stand-alone `STOCK_ADJUSTMENT` / `STOCK_TRANSFER` vouchers (409 otherwise).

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
   - Reversing a receipt that was since (partly) consumed (`newQty < 0`, or a negative / residual value) is a `409` regardless of the allow flags.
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

#### 2.2.1 Negative-stock recovery true-up (R2 M4)

When a (non-reversal) **inflow** takes a position from `currentQty < 0` to `newQty >= 0`, the shortfall units were issued at the carrying cost but their true cost is the incoming one. The resulting value is therefore re-priced:

- `newTotalValue = newQty x incomingUnitCost` (`0.0000` when `newQty = 0`; for an `exactTotalCost` inflow the unit cost is `exactTotalCost / baseQty`), `newAvgUnitCost = incomingUnitCost`.
- `entryTotalCost = newTotalValue - currentTotalValue`, i.e. **the difference is folded into the entry's own `total_cost`** (one self-describing row; `sum(ledger) = balance` keeps holding; no extra ledger row, no schema change). `unit_cost` stays the incoming cost.
- `revaluation = entryTotalCost - (incomingQty x incomingUnitCost)` (signed, positive = inventory value up) is returned by `recordMovement` as `revaluationAmount` (not persisted: it is only needed by the posting transaction, and a later reversal mirrors the original journal line by line).
- **The owning document posts the matching GL line** so GL Inventory stays equal to stock value: Dr `1130 Inventory` for the full `entryTotalCost`; the own-cost part is offset as before (GRN: Cr `2120 GRNI`; stock adjustment: Cr `5120`; supplier bill: against AP/VAT) and the `revaluationAmount` part is offset to **COGS** (`5110`, the item category's COGS account): Cr COGS when positive (stock was over-costed when issued), Dr COGS when negative. A credit-note restock needs no extra line (its offset is already COGS for the full `total_cost`). A stock transfer into a negative location posts a dedicated `source_doc_type = STOCK_TRANSFER` journal containing only the Inventory / COGS true-up (normal transfers still post nothing).
- Reversal inflows (undoing an issue) are exact mirrors and never re-priced; reversing the recovery receipt itself stays a `409` once the position was consumed.

#### 2.2.2 Rounding residue on a receipt reversal (R2 m9)

Reversing a receipt takes out exactly the value it added. If that leaves **quantity 0** and a value residue of at most `0.0100` (accumulated moving-average rounding, not consumption), the residue is absorbed into the reversal entry's `total_cost` (`revaluationAmount = -residue`) so the balance lands on `0 / 0.0000`. `reverseVoucher` returns the matching correction lines (`journalAdjustmentLines`: Cr/Dr Inventory vs Dr/Cr `5120 Inventory Adjustment`) and the owning document passes them to `PostingEngineService.reverseEntry({ extraLines })`, which appends them to the contra entry (the contra otherwise mirrors the original). A larger residue is still a `409`.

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
   - The period row is read `FOR SHARE` inside the posting transaction and `updateFiscalPeriodStatus` takes `FOR UPDATE`, so a close/lock waits for in-flight postings and later postings see the new status (no post-after-close race).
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
| **Goods Receipt (GRN)** | Stock **IN** (`+base_qty` @ PO unit cost, updates MWA) | Dr `1130 Inventory` / Cr `2120 GRNI`. Recovering a negative position adds the true-up leg (section 2.2.1): Dr `1130` for the extra value / Cr `5110 COGS` (reverse when negative) |
| **Supplier Bill** | None (when matched to GRN) or Stock IN (direct) | Dr `2120 GRNI` (or Expense/Inventory) + Dr `1140 VAT Input` / Cr `2110 Accounts Payable [Partner]` |
| **Delivery Note (DN)** | Stock **OUT** (`-base_qty` @ locked MWA cost) | Dr `5110 COGS` / Cr `1130 Inventory` |
| **Sales Invoice (SINV)** | None (if delivered via DN) or Stock OUT + COGS (direct invoice) | Dr `1120 Accounts Receivable [Partner]` / Cr `4110 Sales Revenue` + Cr `2130 VAT Output (15%)` |
| **Customer Receipt (`PAY`)** | None | Dr `1111/1112 Cash or Bank` / Cr `1120 Accounts Receivable [Partner]`. Foreign currency: AR is credited per allocation at the *invoice's* exchange rate; the difference to the cash leg (payment rate) is the realized FX gain (Cr `4210`) or loss (Dr `5220`) |
| **Supplier Payment (`PAY`)** | None | Dr `2110 Accounts Payable [Partner]` / Cr `1111/1112 Cash or Bank`. Foreign currency: AP is debited per allocation at the *bill's* rate; the difference to the cash leg is realized FX gain/loss |
| **Stock Adjustment (`STKA`)** | Stock **IN** or **OUT** | Positive: Dr `1130 Inventory` (item category inventory account) / Cr `5120 Inventory Adjustment`; Negative: Dr `5120` / Cr `1130`. Amount = sum of the entries' `total_cost`; `source_doc_type = STOCK_ADJUSTMENT`, `source_doc_id = voucher id` |
| **Stock Transfer (`STKT`)** | Stock OUT at source + IN at destination (same value) | None: value moves inside Inventory (the inventory account is per item category, not per warehouse). Exception: a receiving location recovering from a negative position posts the section 2.2.1 true-up (Dr/Cr `1130` vs `5110`), `source_doc_type = STOCK_TRANSFER`, reversed together with the voucher |

**Known gaps (deliberately deferred, Tier 5 / R2 ledger core):** segregation of duties (a user can create, approve and post their own document/payment), bounds on the client-supplied posting-date override, a policy for draft-number gaps (draft documents consume gapless numbers at creation), and a true-up for a *reversal* inflow that recovers a negative position at a lower cost (rejected with 422: a reversal journal is an exact mirror). Negative-stock recovery by ordinary inflows is handled by the true-up in section 2.2.1 and the receipt-reversal rounding residue by section 2.2.2.

---

## 5. Financial Reporting Queries

- **Trial Balance:** Aggregates `journal_entry_lines` joined with `journal_entries` (filtered by `company_id`, optional `branch_id`, `posting_date` range, excluding `REVERSED`? Note: because contra-reversals negate posted entries mathematically, summing all `POSTED` and `REVERSED` + their contra rows yields exact period activity, or filtering `status IN ('POSTED', 'REVERSED')` produces identical net balances when contra entries are present; closing/reversing pairs always net to `0.0000`). All totals are summed in PostgreSQL `NUMERIC(19,4)` and formatted via `decimal.js`.
- **General Ledger (GL) Statement:** Lists chronological `journal_entry_lines` per account (and optional `partner_id`) with opening balance (`posting_date < fromDate`), period debits/credits, and running balance.

---

## 6. Global Lock Order (deadlock freedom)

Posting and reversal flows touch the same rows (a stock balance, the document counters, the journal counter). Two transactions that take two of them in opposite orders deadlock (`40P01`). **Every** flow therefore takes locks in this ONE order, and a flow may skip a level but never go back up:

| # | Lock | Taken by |
|---|---|---|
| 1 | Source / parent document rows (`FOR UPDATE`: the document itself, then its source INVOICE/BILL/ORDER/DELIVERY...; payment entry, then its allocation targets sorted by id) | `lockDocumentForUpdate`, treasury `lockPaymentForUpdate` / `lock*TargetForUpdate` |
| 2 | Original voucher's `stock_ledger_entries` rows (`FOR UPDATE`, reversal only) | `reverseVoucher` |
| 3 | Fiscal period (`FOR SHARE`; a period close takes `FOR UPDATE`) | `OrgService.requireOpenFiscalPeriod` |
| 4 | **Stock balances**, all `(warehouse_id, item_id)` pairs of the voucher, sorted, **before any counter** | `StockLedgerService.preLockBalances` |
| 5 | Document / `STKA` / `STKT` / `STKR` counters (`document_sequences` rows) | `SequenceService.nextValue` |
| 6 | **Journal counter (`JE`) and the journal row being reversed, always LAST** | `PostingEngineService.postEntry` / `reverseEntry` |

Consequences applied in code:

- **Posting** (sales DN/INV/CN, purchasing GRN/BILL/DN, vertical job completion, stock adjustment): document(s) -> period -> `preLockBalances` -> stock movements -> (`STKA`/`STKT` counter) -> `postEntry`.
- **Reversal** (document reversals, `reverseVoucher`): document(s) -> `reverseVoucher` (ledger rows -> period -> `preLockBalances` -> `STKR` counter -> movements) -> `reverseEntry`. Document reversal flows call the **stock side first** and reverse their journal afterwards (they used to reverse the journal first, which inverted the order against postings and deadlocked). `reverseVoucher` for a stand-alone adjustment/transfer reverses its journal as its very last step.
- `createAdjustment` / `createTransfer` pre-lock the balances before drawing their `STKA` / `STKT` number.
- Treasury payments and manual journals never touch stock; they take document rows (sorted) and then the journal counter, which is consistent with the order above.
- Callers pre-lock sorted pairs once; `recordMovement` re-takes the already-held row lock (re-entrant, no wait).

Verification: unit specs assert the call order (`stock-ledger.spec.ts`, `sales.spec.ts`, `purchasing.spec.ts`, `verticals.spec.ts`), and the live probe `tests/e2e/tier5-hardening/r2-lock-order-and-recovery.test.ts` races posting against reversal of DN / GRN / stock adjustments on the same item (6 concurrent flows per round) and asserts `pg_stat_database.deadlocks` does not move (against the previous order the same probe records one deadlock per round).
