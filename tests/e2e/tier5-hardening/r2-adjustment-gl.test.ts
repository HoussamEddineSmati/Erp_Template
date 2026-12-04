import { describe, expect, it } from 'vitest';
import { assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import {
  collectLedgerViolations,
  ledgerQuery,
  netBaseByAccount,
} from '../helpers/ledger-invariants.js';
import {
  POSTING_DATE,
  adjustStock,
  loginAdminFixture,
  newStockItem,
  stockBalance,
} from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3) B3: stock adjustments post to the GL (Dr/Cr Inventory vs Inventory Adjustment),
 * voucher reversal reverses that journal, transfers post nothing; reversal numbering (M1) and
 * reversal-date rule (m3). Self-isolating: new item per test and every GL assertion is scoped to the
 * journals this test created, so it holds on a shared, concurrently used database.
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())(
  'Tier 5 R2: stock adjustments post to the GL and reverse with it',
  () => {
    it('B3: a positive adjustment posts Dr 1130 / Cr 5120 for sum(total cost) and the GL inventory movement equals the stock valuation', async () => {
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'ADJGL');

      const adj = await adjustStock(f, item, '10.000000', '100.0000');
      expect(adj.journalEntryId).toBeTruthy();

      const jeRes = await f.client.get(`/accounting/journals/${adj.journalEntryId}`);
      assertStatus(jeRes, 200, 'Fetch adjustment journal');
      const je = unwrapData<{
        status: string;
        sourceModule: string;
        sourceDocType: string;
        sourceDocId: string;
        sourceDocNumber: string;
        postingDate: string;
        totalDebit: string;
        lines: Array<{ accountId: string; debit: string; credit: string }>;
      }>(jeRes);
      expect(je.status).toBe('POSTED');
      expect(je.sourceDocType).toBe('STOCK_ADJUSTMENT');
      expect(je.sourceDocId).toBe(adj.voucherId);
      expect(je.sourceDocNumber).toBe(adj.voucherNumber);
      expect(je.postingDate).toBe(POSTING_DATE);
      expect(Number(je.totalDebit)).toBe(1000);

      const net = await netBaseByAccount([adj.journalEntryId!]);
      expect(net.find((n) => n.code === '1130')?.net).toBe(1000);
      expect(net.find((n) => n.code === '5120')?.net).toBe(-1000);

      // The journal's inventory movement equals the item's stock valuation movement.
      expect(Number((await stockBalance(f, item)).totalValue)).toBe(net.find((n) => n.code === '1130')?.net);

      expect(await collectLedgerViolations({ journalEntryIds: [adj.journalEntryId!], itemIds: [item] })).toEqual([]);
    });

    it('B3: a negative adjustment posts the reverse at the moving-average cost', async () => {
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'ADJNEG');
      await adjustStock(f, item, '10.000000', '100.0000');
      const out = await adjustStock(f, item, '-4.000000');
      expect(out.journalEntryId).toBeTruthy();
      const net = await netBaseByAccount([out.journalEntryId!]);
      expect(net.find((n) => n.code === '1130')?.net).toBe(-400);
      expect(net.find((n) => n.code === '5120')?.net).toBe(400);
      const bal = await stockBalance(f, item);
      expect(Number(bal.totalValue)).toBe(600);
      expect(await collectLedgerViolations({ journalEntryIds: [out.journalEntryId!], itemIds: [item] })).toEqual([]);
    });

    it('B3: reversing the adjustment voucher reverses its journal (contra mirrors) and nets to zero on every account', async () => {
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'ADJREV');
      const adj = await adjustStock(f, item, '6.000000', '50.0000');

      const revRes = await f.client.post(
        `/inventory/vouchers/${adj.voucherType}/${adj.voucherId}/reverse`,
        { reason: 'Entered in error' },
      );
      assertStatus(revRes, [200, 201], 'Reverse adjustment voucher');
      const rev = unwrapData<{ voucherNumber: string; contraJournalEntryId: string | null }>(revRes);
      expect(rev.contraJournalEntryId).toBeTruthy();
      // M1: the reversal voucher comes from the dedicated STKR series, not STKA
      expect(rev.voucherNumber).toMatch(/^STKR-[A-Z0-9]+-\d{4}-\d{5}$/);

      const jeRes = await f.client.get(`/accounting/journals/${adj.journalEntryId}`);
      expect(unwrapData<{ status: string }>(jeRes).status).toBe('REVERSED');

      // original + contra net to zero on every account
      const netAll = await netBaseByAccount([adj.journalEntryId!, rev.contraJournalEntryId!]);
      expect(netAll.every((n) => n.net === 0)).toBe(true);
      expect((await stockBalance(f, item)).qtyOnHand).toBe('0.000000');
      expect(
        await collectLedgerViolations({
          journalEntryIds: [adj.journalEntryId!, rev.contraJournalEntryId!],
          itemIds: [item],
        }),
      ).toEqual([]);

      // a second reversal is refused
      const again = await f.client.post(`/inventory/vouchers/${adj.voucherType}/${adj.voucherId}/reverse`, {});
      assertErrorEnvelope(again, [409], 'Second reversal');
    });

    it('B3: transfers post no GL entry and leave GL inventory untouched', async () => {
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'XFER');
      const seed = await adjustStock(f, item, '8.000000', '25.0000');

      const res = await f.client.post('/inventory/transfers', {
        fromWarehouseId: f.ctx.whRydId,
        toWarehouseId: f.ctx.whJedId,
        postingDate: POSTING_DATE,
        lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '3.000000' }],
      });
      assertStatus(res, [200, 201], 'Transfer');
      const voucher = unwrapData<{ voucherId: string; voucherNumber: string }>(res);
      expect(voucher.voucherNumber).toMatch(/^STKT-/);

      const jes = await ledgerQuery('SELECT id FROM journal_entries WHERE source_doc_id = $1', [voucher.voucherId]);
      expect(jes).toHaveLength(0);
      // the only journal for this item's stock is the seed adjustment's; value is conserved
      const rydValue = Number((await stockBalance(f, item)).totalValue);
      const jedValue = Number((await stockBalance(f, item, f.ctx.whJedId)).totalValue);
      expect(rydValue + jedValue).toBe(200);
      expect(await collectLedgerViolations({ journalEntryIds: [seed.journalEntryId!], itemIds: [item] })).toEqual([]);
    });

    it('m3: a stock voucher reversal dated before the original posting date is rejected with 422 and changes nothing', async () => {
      const f = await loginAdminFixture();
      const item = await newStockItem(f, 'ADJDATE');
      const adj = await adjustStock(f, item, '2.000000', '10.0000');
      const res = await f.client.post(`/inventory/vouchers/${adj.voucherType}/${adj.voucherId}/reverse`, {
        postingDate: '2026-11-01',
      });
      assertErrorEnvelope(res, [422], 'Reversal dated before original');
      expect((await stockBalance(f, item)).qtyOnHand).toBe('2.000000');
      const je = await f.client.get(`/accounting/journals/${adj.journalEntryId}`);
      expect(unwrapData<{ status: string }>(je).status).toBe('POSTED');
    });
  },
);
