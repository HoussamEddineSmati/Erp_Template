import { describe, expect, it } from 'vitest';
import { assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import { collectLedgerViolations, ledgerQuery } from '../helpers/ledger-invariants.js';
import { createAndPostGrn, submitApprovePostDoc } from '../tier4-scenarios/_scenario-helpers.js';
import {
  adjustStock,
  createCustomerFixture,
  loginAdminFixture,
  newStockItem,
  postSalesDoc,
  stockBalance,
} from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3) M1 + M2: reversing a receipt that was (partly) consumed must be refused instead
 * of corrupting the moving-weighted-average position; reversal vouchers never consume the reversed
 * document's own gapless series; the stock ledger always sums to the balance.
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2: MWA integrity on reversal and reversal numbering', () => {
  it('M2: reversing a partially consumed receipt (stock adjustment voucher) is refused with 409 and nothing changes', async () => {
    const f = await loginAdminFixture();
    const item = await newStockItem(f, 'MWA', '1.0000');
    await adjustStock(f, item, '10.000000', '1.0000');
    const second = await adjustStock(f, item, '10.000000', '100.0000');
    await adjustStock(f, item, '-9.000000'); // consumed at the moving average 50.50

    const before = await stockBalance(f, item);
    expect(before.qtyOnHand).toBe('11.000000');
    expect(Number(before.totalValue)).toBeCloseTo(555.5, 4);

    const res = await f.client.post(`/inventory/vouchers/${second.voucherType}/${second.voucherId}/reverse`, {});
    assertErrorEnvelope(res, [409], 'Reverse consumed receipt');

    const after = await stockBalance(f, item);
    expect(after).toMatchObject({
      qtyOnHand: before.qtyOnHand,
      totalValue: before.totalValue,
      avgUnitCost: before.avgUnitCost,
    });
    expect(await collectLedgerViolations({ itemIds: [item] })).toEqual([]);
  });

  it('M2: reversing a purchase receipt after its stock was delivered is refused (409), stock and ledger stay consistent', async () => {
    const f = await loginAdminFixture();
    const item = await newStockItem(f, 'MWAGRN', '1.0000');
    const customerId = await createCustomerFixture(f, 'MWA');

    const grn1 = await createAndPostGrn(f.client, {
      partnerId: f.ctx.supplierId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '10.000000', unitPrice: '1.0000', taxId: f.ctx.vat15Id }],
    });
    const grn2 = await createAndPostGrn(f.client, {
      partnerId: f.ctx.supplierId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '10.000000', unitPrice: '100.0000', taxId: f.ctx.vat15Id }],
    });
    await postSalesDoc(f, {
      docType: 'DELIVERY',
      partnerId: customerId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '9.000000', unitPrice: '5.0000' }],
    });
    const mid = await stockBalance(f, item);
    expect(mid.qtyOnHand).toBe('11.000000');

    const rev = await f.client.post(`/purchasing/documents/${String(grn2.id)}/reverse`, { reason: 'too late' });
    assertErrorEnvelope(rev, [409], 'Reverse consumed GRN');
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: mid.qtyOnHand, totalValue: mid.totalValue });
    const doc = unwrapData<{ status: string }>(await f.client.get(`/purchasing/documents/${String(grn2.id)}`));
    expect(doc.status).toBe('POSTED');
    expect(await collectLedgerViolations({ itemIds: [item], sourceDocIds: [String(grn1.id), String(grn2.id)] })).toEqual([]);
  });

  it('M2: an untouched receipt reverses exactly (qty, avg and value back to zero) and valuation never goes negative', async () => {
    const f = await loginAdminFixture();
    const item = await newStockItem(f, 'MWAOK', '7.0000');
    const grn = await createAndPostGrn(f.client, {
      partnerId: f.ctx.supplierId,
      warehouseId: f.ctx.whRydId,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '7.000000', unitPrice: '33.3333', taxId: f.ctx.vat15Id }],
    });
    assertStatus(
      await f.client.post(`/purchasing/documents/${String(grn.id)}/reverse`, {}),
      [200, 201],
      'Reverse untouched GRN',
    );
    expect(await stockBalance(f, item)).toMatchObject({ qtyOnHand: '0.000000', totalValue: '0.0000', avgUnitCost: '0.0000' });
    expect(await collectLedgerViolations({ itemIds: [item], sourceDocIds: [String(grn.id)] })).toEqual([]);
  });

  it('M1: reversing a document consumes the dedicated STKR series, never the document series', async () => {
    const f = await loginAdminFixture();
    const item = await newStockItem(f, 'NUM', '10.0000');
    await adjustStock(f, item, '5.000000', '10.0000');
    const customerId = await createCustomerFixture(f, 'NUM');

    const create = async () =>
      unwrapData<{ id: string; docNumber: string }>(
        await f.client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customerId,
          branchId: f.ctx.branchRydId,
          warehouseId: f.ctx.whRydId,
          docDate: '2026-11-29',
          lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '1.000000', unitPrice: '20.0000' }],
        }),
      );
    const first = await create();
    await submitApprovePostDoc(f.client, '/sales/documents', first.id);
    assertStatus(await f.client.post(`/sales/documents/${first.id}/reverse`, { reason: 'numbering probe' }), [200, 201], 'Reverse');

    const reversalVouchers = await ledgerQuery<{ voucher_number: string }>(
      `SELECT DISTINCT voucher_number FROM stock_ledger_entries
        WHERE is_reversal AND reversal_of_entry_id IN (SELECT id FROM stock_ledger_entries WHERE voucher_id = $1)`,
      [first.id],
    );
    expect(reversalVouchers).toHaveLength(1);
    expect(reversalVouchers[0]!.voucher_number).toMatch(/^STKR-/);
    const clash = await ledgerQuery(
      'SELECT 1 FROM sales_documents WHERE doc_number = $1 AND id <> $2',
      [reversalVouchers[0]!.voucher_number, first.id],
    );
    expect(clash).toHaveLength(0);

    // The reversal voucher is numbered from its own series, whose prefix differs from the invoice's.
    // (Asserting "next invoice = previous + 1" would be racy: other suites consume SINV numbers
    // concurrently. The series separation is what guarantees the reversal can never burn one.)
    expect(first.docNumber.split('-')[0]).not.toBe('STKR');
    expect(reversalVouchers[0]!.voucher_number.split('-')[0]).toBe('STKR');
  });
});
