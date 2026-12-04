import { DATABASE_URL, type PgClientInstance, loadPgModule } from './env.js';

/**
 * Reusable ledger invariant checks (Tier 5 / R2, ported from the adversarial audit's inv.sql).
 *
 * Every check returns the OFFENDING rows (empty array == invariant holds), so a test can assert
 * `expect(await checkX()).toEqual([])` and get the violating rows in the failure message.
 *
 * Scoping: the shared dev database accumulates data from every suite, so each check accepts an
 * optional scope (ids created by the calling test). Unscoped calls inspect the whole company and
 * are only meaningful on a database where every flow honours the invariants (a fresh gate DB).
 * The delta helpers (`snapshotInventory` + `assertInventoryDeltaConsistent`) are robust on any DB.
 */

export type Row = Record<string, unknown>;

export interface InvariantScope {
  /** Restrict to one company (defaults to all companies). */
  companyId?: string;
  /** journal_entries.id values (and, for the contra checks, their contras) to inspect. */
  journalEntryIds?: readonly string[];
  /** journal_entries.source_doc_id values (document / voucher ids) to inspect. */
  sourceDocIds?: readonly string[];
  /** stock_balances.item_id values to inspect. */
  itemIds?: readonly string[];
  /** sales_documents / purchase_documents ids to inspect. */
  documentIds?: readonly string[];
}

export async function withLedgerDb<T>(fn: (pg: PgClientInstance) => Promise<T>): Promise<T> {
  const { Client } = await loadPgModule();
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

const uuidList = (ids: readonly string[] | undefined): string[] | null =>
  ids && ids.length > 0 ? [...ids] : null;

/** 1. Every journal entry balances in base currency and matches its header totals. */
export async function checkJournalsBalanced(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT je.entry_number, SUM(l.base_debit) AS base_debit, SUM(l.base_credit) AS base_credit,
              je.total_debit, je.total_credit
         FROM journal_entries je
         JOIN journal_entry_lines l ON l.journal_entry_id = je.id
        WHERE ($1::uuid IS NULL OR je.company_id = $1)
          AND (($2::uuid[] IS NULL AND $3::uuid[] IS NULL)
               OR je.id = ANY(COALESCE($2::uuid[], '{}'))
               OR je.source_doc_id = ANY(COALESCE($3::uuid[], '{}')))
        GROUP BY je.id
       HAVING SUM(l.base_debit) <> SUM(l.base_credit)
           OR SUM(l.base_debit) <> je.total_debit
           OR SUM(l.base_credit) <> je.total_credit`,
      [scope.companyId ?? null, uuidList(scope.journalEntryIds), uuidList(scope.sourceDocIds)],
    );
    return res.rows;
  });
}

/** 2. Every contra entry mirrors its original line by line; originals are REVERSED and linked back. */
export async function checkContraMirrors(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT o.entry_number AS original, c.entry_number AS contra
         FROM journal_entries c
         JOIN journal_entries o ON o.id = c.reversal_of_entry_id
        WHERE ($1::uuid IS NULL OR c.company_id = $1)
          AND (($2::uuid[] IS NULL AND $3::uuid[] IS NULL)
               OR o.id = ANY(COALESCE($2::uuid[], '{}'))
               OR c.id = ANY(COALESCE($2::uuid[], '{}'))
               OR o.source_doc_id = ANY(COALESCE($3::uuid[], '{}')))
          AND (
            EXISTS (SELECT 1 FROM journal_entry_lines ol
                     WHERE ol.journal_entry_id = o.id
                       AND NOT EXISTS (SELECT 1 FROM journal_entry_lines cl
                                        WHERE cl.journal_entry_id = c.id
                                          AND cl.line_no = ol.line_no
                                          AND cl.account_id = ol.account_id
                                          AND cl.base_debit = ol.base_credit
                                          AND cl.base_credit = ol.base_debit
                                          AND COALESCE(cl.partner_id::text, '') = COALESCE(ol.partner_id::text, '')))
            OR (SELECT COUNT(*) FROM journal_entry_lines WHERE journal_entry_id = o.id)
               <> (SELECT COUNT(*) FROM journal_entry_lines WHERE journal_entry_id = c.id)
            OR o.status <> 'REVERSED'
            OR o.reversed_by_entry_id IS DISTINCT FROM c.id
          )`,
      [scope.companyId ?? null, uuidList(scope.journalEntryIds), uuidList(scope.sourceDocIds)],
    );
    return res.rows;
  });
}

/** 2b. No journal entry is reversed more than once. */
export async function checkSingleReversal(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT reversal_of_entry_id, COUNT(*) AS contras
         FROM journal_entries
        WHERE reversal_of_entry_id IS NOT NULL
          AND ($1::uuid IS NULL OR company_id = $1)
          AND ($2::uuid[] IS NULL OR reversal_of_entry_id = ANY($2))
        GROUP BY 1 HAVING COUNT(*) > 1`,
      [scope.companyId ?? null, uuidList(scope.journalEntryIds)],
    );
    return res.rows;
  });
}

/** 3. stock_balances equals the sum of the append-only stock ledger (quantity and value). */
export async function checkStockBalancesMatchLedger(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT b.warehouse_id, b.item_id, b.qty_on_hand, COALESCE(s.q, 0) AS ledger_qty,
              b.total_value, COALESCE(s.v, 0) AS ledger_value
         FROM stock_balances b
         LEFT JOIN (SELECT company_id, warehouse_id, item_id, SUM(qty_delta) AS q,
                           SUM(CASE WHEN qty_delta > 0 THEN total_cost ELSE -total_cost END) AS v
                      FROM stock_ledger_entries GROUP BY 1, 2, 3) s
                USING (company_id, warehouse_id, item_id)
        WHERE ($1::uuid IS NULL OR b.company_id = $1)
          AND ($2::uuid[] IS NULL OR b.item_id = ANY($2))
          AND (b.qty_on_hand <> COALESCE(s.q, 0) OR b.total_value <> COALESCE(s.v, 0))`,
      [scope.companyId ?? null, uuidList(scope.itemIds)],
    );
    return res.rows;
  });
}

/** 3b. No negative valuation, no residual value on an empty position (negative qty needs the allow flag). */
export async function checkStockValuationSane(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT b.warehouse_id, b.item_id, b.qty_on_hand, b.avg_unit_cost, b.total_value
         FROM stock_balances b
         JOIN items i ON i.id = b.item_id
         JOIN companies c ON c.id = b.company_id
        WHERE ($1::uuid IS NULL OR b.company_id = $1)
          AND ($2::uuid[] IS NULL OR b.item_id = ANY($2))
          AND ((b.qty_on_hand < 0 AND NOT i.allow_negative_stock AND NOT c.allow_negative_stock)
            OR (b.qty_on_hand >= 0 AND b.total_value < 0)
            OR (b.qty_on_hand = 0 AND b.total_value <> 0))`,
      [scope.companyId ?? null, uuidList(scope.itemIds)],
    );
    return res.rows;
  });
}

/** 4. paid_amount equals the sum of POSTED allocations; paid + credited never exceeds the total. */
export async function checkPaidAmountsMatchAllocations(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const sub = (docTable: string) => `
      SELECT d.doc_number, d.grand_total, d.paid_amount, d.credited_amount, COALESCE(a.s, 0) AS allocated
        FROM ${docTable} d
        LEFT JOIN (SELECT pa.target_id, SUM(pa.allocated_amount) AS s
                     FROM payment_allocations pa
                     JOIN payment_entries p ON p.id = pa.payment_entry_id
                    WHERE p.status = 'POSTED' GROUP BY 1) a ON a.target_id = d.id
       WHERE ($1::uuid IS NULL OR d.company_id = $1)
         AND ($2::uuid[] IS NULL OR d.id = ANY($2))
         AND (d.paid_amount <> COALESCE(a.s, 0)
              OR d.paid_amount + d.credited_amount > d.grand_total)`;
    const res = await pg.query(
      `${sub('sales_documents')} UNION ALL ${sub('purchase_documents')}`,
      [scope.companyId ?? null, uuidList(scope.documentIds)],
    );
    return res.rows;
  });
}

/** 5. The trial balance (all base debits vs credits) balances per company. */
export async function checkTrialBalanceBalanced(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT je.company_id, SUM(l.base_debit) AS debit, SUM(l.base_credit) AS credit
         FROM journal_entries je JOIN journal_entry_lines l ON l.journal_entry_id = je.id
        WHERE ($1::uuid IS NULL OR je.company_id = $1)
        GROUP BY 1 HAVING SUM(l.base_debit) <> SUM(l.base_credit)`,
      [scope.companyId ?? null],
    );
    return res.rows;
  });
}

/** 6. Document / journal numbers are unique per company. */
export async function checkNoDuplicateDocNumbers(scope: InvariantScope = {}): Promise<Row[]> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query(
      `SELECT doc_number, COUNT(*) AS n FROM (
         SELECT company_id, doc_number FROM sales_documents
         UNION ALL SELECT company_id, doc_number FROM purchase_documents
         UNION ALL SELECT company_id, doc_number FROM payment_entries
         UNION ALL SELECT company_id, entry_number FROM journal_entries) x
        WHERE ($1::uuid IS NULL OR company_id = $1)
        GROUP BY company_id, doc_number HAVING COUNT(*) > 1`,
      [scope.companyId ?? null],
    );
    return res.rows;
  });
}

export interface InventorySnapshot {
  /** Net GL balance (debit - credit) of INVENTORY sub-type accounts. */
  glInventory: number;
  /** Sum of stock_balances.total_value. */
  stockValue: number;
}

/** 7. GL Inventory control balance vs. sum of stock value for a company (point-in-time). */
export async function snapshotInventory(companyId: string): Promise<InventorySnapshot> {
  return withLedgerDb(async (pg) => {
    const gl = await pg.query<{ v: string }>(
      `SELECT COALESCE(SUM(l.base_debit - l.base_credit), 0) AS v
         FROM journal_entry_lines l
         JOIN journal_entries je ON je.id = l.journal_entry_id
         JOIN accounts a ON a.id = l.account_id
        WHERE je.company_id = $1 AND a.sub_type = 'INVENTORY'`,
      [companyId],
    );
    const stock = await pg.query<{ v: string }>(
      `SELECT COALESCE(SUM(total_value), 0) AS v FROM stock_balances WHERE company_id = $1`,
      [companyId],
    );
    return { glInventory: Number(gl.rows[0]?.v ?? 0), stockValue: Number(stock.rows[0]?.v ?? 0) };
  });
}

/**
 * Robust on any database: between two snapshots the GL Inventory balance must move by exactly the
 * same amount as the stock valuation (otherwise some flow changed stock without its journal).
 */
export function inventoryDeltaMismatch(before: InventorySnapshot, after: InventorySnapshot): number {
  const glDelta = after.glInventory - before.glInventory;
  const stockDelta = after.stockValue - before.stockValue;
  return Math.round((glDelta - stockDelta) * 10_000) / 10_000;
}

/** Net base balance (debit - credit) of every journal line on the given accounts for given entries. */
export async function netBaseByAccount(
  entryIds: readonly string[],
): Promise<Array<{ code: string; subType: string | null; net: number }>> {
  if (entryIds.length === 0) {
    return [];
  }
  return withLedgerDb(async (pg) => {
    const res = await pg.query<{ code: string; sub_type: string | null; net: string }>(
      `SELECT a.code, a.sub_type, SUM(l.base_debit - l.base_credit) AS net
         FROM journal_entry_lines l JOIN accounts a ON a.id = l.account_id
        WHERE l.journal_entry_id = ANY($1::uuid[])
        GROUP BY a.code, a.sub_type ORDER BY a.code`,
      [[...entryIds]],
    );
    return res.rows.map((r) => ({ code: r.code, subType: r.sub_type, net: Number(r.net) }));
  });
}

export interface LedgerInvariantReport {
  check: string;
  violations: Row[];
}

/**
 * Runs the structural checks and returns only the failing ones (empty == healthy).
 *
 * Journal checks run only when journalEntryIds / sourceDocIds are given, stock checks only when
 * itemIds are given, paid-amount checks only when documentIds are given: an unscoped call would
 * inspect other suites' data on a shared database. Pass `{ global: true }` (fresh gate database)
 * to also run the whole-company checks (trial balance, duplicate numbers) and all unscoped checks.
 */
export async function collectLedgerViolations(
  scope: InvariantScope & { global?: boolean } = {},
): Promise<LedgerInvariantReport[]> {
  const hasJournalScope = Boolean(scope.journalEntryIds?.length || scope.sourceDocIds?.length);
  const checks: Array<[string, () => Promise<Row[]>]> = [];
  if (hasJournalScope || scope.global) {
    checks.push(
      ['journals-balanced', () => checkJournalsBalanced(scope)],
      ['contra-mirrors', () => checkContraMirrors(scope)],
      ['single-reversal', () => checkSingleReversal(scope)],
    );
  }
  if (scope.itemIds?.length || scope.global) {
    checks.push(
      ['stock-balances-match-ledger', () => checkStockBalancesMatchLedger(scope)],
      ['stock-valuation-sane', () => checkStockValuationSane(scope)],
    );
  }
  if (scope.documentIds?.length || scope.global) {
    checks.push(['paid-amounts-match-allocations', () => checkPaidAmountsMatchAllocations(scope)]);
  }
  if (scope.global) {
    checks.push(
      ['trial-balance-balanced', () => checkTrialBalanceBalanced(scope)],
      ['no-duplicate-doc-numbers', () => checkNoDuplicateDocNumbers(scope)],
    );
  }
  const failing: LedgerInvariantReport[] = [];
  for (const [check, run] of checks) {
    const violations = await run();
    if (violations.length > 0) {
      failing.push({ check, violations });
    }
  }
  return failing;
}

/** Lookup helper shared by tests: id of an account by code for a company. */
export async function accountIdByCode(companyId: string, code: string): Promise<string> {
  return withLedgerDb(async (pg) => {
    const res = await pg.query<{ id: string }>(
      'SELECT id FROM accounts WHERE company_id = $1 AND code = $2',
      [companyId, code],
    );
    const id = res.rows[0]?.id;
    if (!id) {
      throw new Error(`Account ${code} not found for company ${companyId}`);
    }
    return id;
  });
}

/** Test-only escape hatch: run an arbitrary read-only query. */
export async function ledgerQuery<R extends Row = Row>(sql: string, params: unknown[] = []): Promise<R[]> {
  return withLedgerDb(async (pg) => (await pg.query<R>(sql, params)).rows);
}
