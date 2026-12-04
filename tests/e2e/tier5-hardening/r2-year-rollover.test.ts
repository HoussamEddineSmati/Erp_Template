import { describe, expect, it } from 'vitest';
import { assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import { runTag } from '../helpers/fixtures.js';
import { accountIdByCode, ledgerQuery, withLedgerDb } from '../helpers/ledger-invariants.js';
import { extractArray } from '../tier4-scenarios/_scenario-helpers.js';
import {
  adjustStock,
  createCustomerFixture,
  createIsolatedFiscalYear,
  loginAdminFixture,
  newStockItem,
} from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3) M7: a new fiscal year must never break posting because a counter is missing.
 * createFiscalYear provisions every standard doc type for every branch; and even for a year whose
 * counters were never provisioned (legacy data) the ledger paths provision on demand.
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2: year rollover sequence provisioning', () => {
  const STANDARD = ['SQ', 'SO', 'DN', 'SINV', 'SCN', 'PO', 'GRN', 'BILL', 'BDN', 'PAY', 'JE', 'STKA', 'STKT', 'STKR', 'JOB'];

  it('creating a fiscal year provisions every standard doc type for every branch', async () => {
    const f = await loginAdminFixture();
    const fy = await createIsolatedFiscalYear(f, runTag('ROLL'));
    for (const branchId of [f.ctx.branchRydId, f.ctx.branchJedId]) {
      const res = await f.client.get(`/sequences?branchId=${encodeURIComponent(branchId)}`);
      assertStatus(res, 200, 'List sequences');
      const forYear = extractArray<{ docType: string; fiscalYear: number | string; nextNumber: number }>(res).filter(
        (s) => Number(s.fiscalYear) === fy.year,
      );
      expect(forYear.map((s) => s.docType).sort()).toEqual([...STANDARD].sort());
      expect(forYear.every((s) => Number(s.nextNumber) === 1)).toBe(true);
    }
  });

  it('adjustments, journals, reversals and payments in a year whose counters do not exist provision them and number from 00001', async () => {
    const f = await loginAdminFixture();
    const fy = await createIsolatedFiscalYear(f, runTag('ROLL'));
    const date = `${fy.year}-03-15`;

    // Simulate a fiscal year created before provisioning existed: drop its counters.
    await withLedgerDb(async (pg) => {
      await pg.query('DELETE FROM document_sequences WHERE company_id = $1 AND fiscal_year = $2', [
        f.ctx.companyId,
        fy.year,
      ]);
    });

    const item = await newStockItem(f, 'ROLL');
    const adj = await adjustStock(f, item, '5.000000', '10.0000', date);
    expect(adj.voucherNumber).toBe(`STKA-RYD-${fy.year}-00001`);
    expect(adj.journalEntryId).toBeTruthy();
    const je = unwrapData<{ entryNumber: string }>(await f.client.get(`/accounting/journals/${adj.journalEntryId}`));
    expect(je.entryNumber).toBe(`JE-RYD-${fy.year}-00001`);

    // reversal voucher (STKR) and the contra journal both provision their own counters
    const rev = await f.client.post(`/inventory/vouchers/${adj.voucherType}/${adj.voucherId}/reverse`, { postingDate: date });
    assertStatus(rev, [200, 201], 'Reverse in new year');
    expect(unwrapData<{ voucherNumber: string }>(rev).voucherNumber).toBe(`STKR-RYD-${fy.year}-00001`);

    // transfer (STKT)
    await adjustStock(f, item, '4.000000', '10.0000', date);
    const tr = await f.client.post('/inventory/transfers', {
      fromWarehouseId: f.ctx.whRydId,
      toWarehouseId: f.ctx.whJedId,
      postingDate: date,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '1.000000' }],
    });
    assertStatus(tr, [200, 201], 'Transfer in new year');
    expect(unwrapData<{ voucherNumber: string }>(tr).voucherNumber).toBe(`STKT-RYD-${fy.year}-00001`);

    // manual journal (JE) and payment (PAY)
    const expense = await accountIdByCode(f.ctx.companyId, '5210');
    const cash = await accountIdByCode(f.ctx.companyId, '1111');
    const manual = await f.client.post('/accounting/journals', {
      postingDate: date,
      lines: [
        { accountId: expense, debit: '3.0000', credit: '0.0000' },
        { accountId: cash, debit: '0.0000', credit: '3.0000' },
      ],
    });
    assertStatus(manual, [200, 201], 'Manual journal in new year');
    const customerId = await createCustomerFixture(f, 'ROLL');
    const pay = await f.client.post('/treasury/payments', {
      paymentType: 'RECEIPT',
      partnerId: customerId,
      bankCashAccountId: f.ctx.bankRydId,
      paymentDate: date,
      paymentMethod: 'BANK_TRANSFER',
      amount: '12.0000',
    });
    assertStatus(pay, [200, 201], 'Payment in new year');
    expect(unwrapData<{ docNumber: string }>(pay).docNumber).toBe(`PAY-RYD-${fy.year}-00001`);

    // every counter is consumed gaplessly: JE used by adjustment, reversal contra, manual journal, ...
    const counters = await ledgerQuery<{ doc_type: string; next_number: number }>(
      `SELECT doc_type, next_number FROM document_sequences
        WHERE company_id = $1 AND branch_id = $2 AND fiscal_year = $3 AND doc_type IN ('STKA','STKR','STKT','JE','PAY')
        ORDER BY doc_type`,
      [f.ctx.companyId, f.ctx.branchRydId, fy.year],
    );
    const next = Object.fromEntries(counters.map((c) => [c.doc_type, Number(c.next_number)]));
    expect(next.STKA).toBe(3); // two adjustments
    expect(next.STKR).toBe(2);
    expect(next.STKT).toBe(2);
    expect(next.PAY).toBe(2);
    expect(next.JE).toBeGreaterThanOrEqual(4); // adj JE x2 + contra + manual (+ transfer none)
  });
});
