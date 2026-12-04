import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import {
  collectLedgerViolations,
  inventoryDeltaMismatch,
  ledgerQuery,
  snapshotInventory,
} from '../helpers/ledger-invariants.js';
import { createAndPostGrn, createStockItem } from '../tier4-scenarios/_scenario-helpers.js';
import {
  POSTING_DATE,
  type LedgerFixture,
  adjustStock,
  createCustomerFixture,
  loginAdminFixture,
  postSalesDoc,
  stockBalance,
} from './_r2-ledger-fixtures.js';
import { runTag } from '../helpers/fixtures.js';

/**
 * Tier 5 / R2 M3 + M4.
 *
 * M3  one global lock order (balances -> counters -> journal counter last): posting and reversal
 *     flows racing on the same (warehouse, item) must never deadlock (Postgres 40P01).
 * M4  negative-stock recovery: an inflow that takes the position from negative back to >= 0 at a
 *     different cost is re-priced (true-up) instead of being rejected, and the GL Inventory
 *     control account keeps equalling the stock value.
 */

async function newNegativeItem(f: LedgerFixture, prefix: string): Promise<string> {
  const item = await createStockItem(f.client, f.ctx, `ZZ-${runTag(prefix)}`, {
    standardCost: '10.0000',
    allowNegativeStock: true,
  });
  return item.id;
}

async function deadlockCount(): Promise<number> {
  const rows = await ledgerQuery<{ d: string }>(
    'SELECT deadlocks::text AS d FROM pg_stat_database WHERE datname = current_database()',
  );
  return Number(rows[0]?.d ?? 0);
}

describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2 M4: negative-stock recovery true-up', () => {
  it('adjustment recovery 5 @ 2 on a -2 / -20.00 position lands on qty 3 / value 6.00 and GL Inventory moves with the stock value', async () => {
    const f = await loginAdminFixture();
    const item = await newNegativeItem(f, 'REC');
    const before = await snapshotInventory(f.ctx.companyId);

    await adjustStock(f, item, '3.000000', '10.0000');
    await adjustStock(f, item, '-5.000000');
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: '-2.000000', totalValue: '-20.0000' });

    const rec = await adjustStock(f, item, '5.000000', '2.0000');
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: '3.000000', totalValue: '6.0000', avgUnitCost: '2.0000' });
    // own cost 10.00 + 16.00 true-up (2 uncovered units were costed 20.00, true cost 4.00)
    expect(rec.entries[0]).toMatchObject({ totalCost: '26.0000' });
    expect((rec.entries[0] as { revaluationAmount?: string }).revaluationAmount).toBe('16.0000');

    const after = await snapshotInventory(f.ctx.companyId);
    // other suites run concurrently on a shared DB: compare this item's own journals instead of
    // the company-wide delta when the delta is polluted
    const mismatch = inventoryDeltaMismatch(before, after);
    if (Math.abs(mismatch) > 0.0001) {
      const own = await ledgerQuery<{ gl: string; stock: string }>(
        `SELECT COALESCE((SELECT SUM(l.base_debit - l.base_credit)
                            FROM journal_entry_lines l
                            JOIN journal_entries je ON je.id = l.journal_entry_id
                            JOIN accounts a ON a.id = l.account_id
                           WHERE a.sub_type = 'INVENTORY'
                             AND je.source_doc_id IN (SELECT DISTINCT voucher_id FROM stock_ledger_entries WHERE item_id = $1)), 0)::text AS gl,
                COALESCE((SELECT SUM(total_value) FROM stock_balances WHERE item_id = $1), 0)::text AS stock`,
        [item],
      );
      expect(Number(own[0]!.gl)).toBeCloseTo(Number(own[0]!.stock), 4);
    }
    expect(await collectLedgerViolations({ itemIds: [item], sourceDocIds: [rec.voucherId] })).toEqual([]);

    // the consumed recovery receipt is a different case: reversing it stays a 409
    const rev = await f.client.post(`/inventory/vouchers/${rec.voucherType}/${rec.voucherId}/reverse`, {});
    expect(rev.status).toBe(409);
  });

  it('a GRN at a lower cost recovers a delivered-without-cover position: stock re-priced, GRN journal balanced with the COGS true-up leg', async () => {
    const f = await loginAdminFixture();
    const item = await newNegativeItem(f, 'RECGRN');
    const customerId = await createCustomerFixture(f, 'REC');
    await adjustStock(f, item, '3.000000', '10.0000');
    await postSalesDoc(f, {
      docType: 'DELIVERY',
      partnerId: customerId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '5.000000', unitPrice: '30.0000' }],
    });
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: '-2.000000', totalValue: '-20.0000' });

    const grn = await createAndPostGrn(f.client, {
      partnerId: f.ctx.supplierId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '5.000000', unitPrice: '2.0000', taxId: f.ctx.vat15Id }],
    });
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: '3.000000', totalValue: '6.0000', avgUnitCost: '2.0000' });

    const lines = await ledgerQuery<{ code: string; sub_type: string | null; net: string }>(
      `SELECT a.code, a.sub_type, SUM(l.base_debit - l.base_credit)::text AS net
         FROM journal_entry_lines l JOIN accounts a ON a.id = l.account_id
        WHERE l.journal_entry_id = $1 GROUP BY a.code, a.sub_type`,
      [String(grn.journalEntryId)],
    );
    const net = (subType: string) => Number(lines.find((l) => l.sub_type === subType)?.net ?? 0);
    expect(net('INVENTORY')).toBeCloseTo(26, 4); // 10.00 receipt + 16.00 true-up
    expect(net('GRNI')).toBeCloseTo(-10, 4);
    expect(net('COGS')).toBeCloseTo(-16, 4);
    expect(
      await collectLedgerViolations({ itemIds: [item], sourceDocIds: [String(grn.id)], journalEntryIds: [String(grn.journalEntryId)] }),
    ).toEqual([]);
  });
});

describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2 M3: one global lock order (no deadlock between posting and reversal)', () => {
  const ITERATIONS = Number(process.env.ERP_LOCK_PROBE_ITERATIONS ?? 12);

  async function createDraft(client: ErpApiClient, route: string, body: Record<string, unknown>): Promise<string> {
    const res = await client.post(route, { docDate: POSTING_DATE, ...body });
    assertStatus(res, [200, 201], `Create ${route}`);
    return unwrapData<{ id: string }>(res).id;
  }

  async function submitAndApprove(client: ErpApiClient, route: string, id: string): Promise<void> {
    const sub = await client.post(`${route}/${id}/submit`, {});
    assertStatus(sub, [200, 201], `Submit ${route}/${id}`);
    if (unwrapData<{ status: string }>(sub).status === 'PENDING_APPROVAL') {
      assertStatus(await client.post(`${route}/${id}/approve`, { comment: 'lock-order probe' }), [200, 201], 'Approve');
    }
  }

  it(`posting vs reversal of DN / GRN / stock adjustments on the SAME item, ${ITERATIONS} rounds x 6 concurrent flows: zero deadlocks, zero 5xx`, async () => {
    const f = await loginAdminFixture();
    const item = (
      await createStockItem(f.client, f.ctx, `ZZ-${runTag('LOCK')}`, { standardCost: '10.0000' })
    ).id;
    const customerId = await createCustomerFixture(f, 'LOCK');
    await adjustStock(f, item, '100000.000000', '10.0000');

    const dnBody = (qty: string) => ({
      docType: 'DELIVERY',
      partnerId: customerId,
      branchId: f.ctx.branchRydId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty, unitPrice: '25.0000' }],
    });
    const grnBody = (qty: string) => ({
      docType: 'RECEIPT',
      partnerId: f.ctx.supplierId,
      branchId: f.ctx.branchRydId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty, unitPrice: '10.0000', taxId: f.ctx.vat15Id }],
    });

    const deadlocksBefore = await deadlockCount();
    const statuses: Array<{ label: string; status: number; body: string }> = [];
    const record = async (label: string, p: Promise<{ status: number; rawText: string }>) => {
      const r = await p;
      statuses.push({ label, status: r.status, body: r.rawText.slice(0, 200) });
    };

    for (let i = 0; i < ITERATIONS; i += 1) {
      // posted documents to reverse during the race
      const dnPosted = await createDraft(f.client, '/sales/documents', dnBody('1.000000'));
      await submitAndApprove(f.client, '/sales/documents', dnPosted);
      assertStatus(await f.client.post(`/sales/documents/${dnPosted}/post`, {}), [200, 201], 'Post DN (setup)');
      const grnPosted = await createDraft(f.client, '/purchasing/documents', grnBody('1.000000'));
      await submitAndApprove(f.client, '/purchasing/documents', grnPosted);
      assertStatus(await f.client.post(`/purchasing/documents/${grnPosted}/post`, {}), [200, 201], 'Post GRN (setup)');
      const adjPosted = await adjustStock(f, item, '1.000000', '10.0000');

      // drafts to post during the race
      const dnNew = await createDraft(f.client, '/sales/documents', dnBody('1.000000'));
      await submitAndApprove(f.client, '/sales/documents', dnNew);
      const grnNew = await createDraft(f.client, '/purchasing/documents', grnBody('1.000000'));
      await submitAndApprove(f.client, '/purchasing/documents', grnNew);

      await Promise.all([
        record('reverse DN', f.client.post(`/sales/documents/${dnPosted}/reverse`, { reason: 'probe' })),
        record('post DN', f.client.post(`/sales/documents/${dnNew}/post`, {})),
        record('reverse GRN', f.client.post(`/purchasing/documents/${grnPosted}/reverse`, { reason: 'probe' })),
        record('post GRN', f.client.post(`/purchasing/documents/${grnNew}/post`, {})),
        record(
          'reverse STKA',
          f.client.post(`/inventory/vouchers/${adjPosted.voucherType}/${adjPosted.voucherId}/reverse`, { reason: 'probe' }),
        ),
        record(
          'create STKA',
          f.client.post('/inventory/adjustments', {
            warehouseId: f.ctx.whRydId,
            postingDate: POSTING_DATE,
            reason: 'lock-order probe',
            lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qtyDelta: '1.000000', unitCost: '10.0000' }],
          }),
        ),
      ]);
    }

    const failures = statuses.filter((s) => s.status >= 500 || /deadlock|40P01/i.test(s.body));
    expect(failures).toEqual([]);
    // every racing flow either succeeded or lost a business-rule check cleanly
    expect(statuses.filter((s) => ![200, 201, 409, 422].includes(s.status))).toEqual([]);
    expect(statuses.filter((s) => s.status === 200 || s.status === 201).length).toBeGreaterThanOrEqual(ITERATIONS * 5);

    // pg_stat_database is flushed asynchronously
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(await deadlockCount()).toBe(deadlocksBefore);
    expect(await collectLedgerViolations({ itemIds: [item] })).toEqual([]);
  }, 600_000);
});
