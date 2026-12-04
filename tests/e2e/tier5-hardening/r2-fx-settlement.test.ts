import { describe, expect, it } from 'vitest';
import { assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi, shouldRunLiveDb } from '../helpers/env.js';
import { runTag } from '../helpers/fixtures.js';
import { collectLedgerViolations, ledgerQuery, netBaseByAccount } from '../helpers/ledger-invariants.js';
import { extractArray } from '../tier4-scenarios/_scenario-helpers.js';
import {
  type LedgerFixture,
  POSTING_DATE,
  createCustomerFixture,
  createSupplierFixture,
  createUsdBankAccount,
  ensureUsdRate,
  loginAdminFixture,
  newStockItem,
  postSalesDoc,
} from './_r2-ledger-fixtures.js';

/**
 * Tier 5 / R2 (BE-3): treasury. B1 base-currency rate forgery, m5 currency vs bank account, m2 overflow
 * and M9 realized FX gain/loss on settlement (AR/AP relieved at the document rate).
 */
describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())('Tier 5 R2: treasury FX settlement and payment integrity', () => {
  interface Payment {
    id: string;
    status: string;
    baseAmount: string;
    exchangeRate: string;
    currencyCode: string;
    journalEntryId?: string;
  }

  async function usdInvoice(f: LedgerFixture, customerId: string, rate: string, amount: string) {
    const item = await newStockItem(f, 'FXSRV');
    return postSalesDoc(f, {
      docType: 'INVOICE',
      partnerId: customerId,
      currencyCode: 'USD',
      exchangeRate: rate,
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '1.000000', unitPrice: amount }],
    });
  }

  async function receipt(
    f: LedgerFixture,
    body: Record<string, unknown>,
  ): Promise<Payment> {
    const created = await f.client.post('/treasury/payments', {
      paymentType: 'RECEIPT',
      paymentDate: POSTING_DATE,
      paymentMethod: 'BANK_TRANSFER',
      ...body,
    });
    assertStatus(created, [200, 201], 'Create payment');
    const p = unwrapData<Payment>(created);
    assertStatus(await f.client.post(`/treasury/payments/${p.id}/submit`, {}), [200, 201], 'Submit payment');
    const posted = await f.client.post(`/treasury/payments/${p.id}/post`, {});
    assertStatus(posted, [200, 201], 'Post payment');
    return unwrapData<Payment>(posted);
  }

  it('M9: a USD receipt at 3.80 settling a USD invoice booked at 3.75 relieves AR at 3.75 and books a 50.00 realized FX gain (AR nets to zero)', async () => {
    const f = await loginAdminFixture();
    await ensureUsdRate(f);
    const usdBank = await createUsdBankAccount(f, runTag('USDB'));
    const customerId = await createCustomerFixture(f, 'FXG');
    const inv = await usdInvoice(f, customerId, '3.750000', '1000.0000');

    const pay = await receipt(f, {
      partnerId: customerId,
      bankCashAccountId: usdBank,
      currencyCode: 'USD',
      exchangeRate: '3.800000',
      amount: '1000.0000',
      allocations: [{ targetType: 'SALES_INVOICE', targetId: inv.id, allocatedAmount: '1000.0000' }],
    });
    expect(pay.status).toBe('POSTED');
    expect(Number(pay.baseAmount)).toBe(3800);

    const net = await netBaseByAccount([pay.journalEntryId!]);
    expect(net.find((n) => n.code === '1112')?.net).toBe(3800); // cash leg at 3.80
    expect(net.find((n) => n.code === '1120')?.net).toBe(-3750); // AR relieved at the invoice rate
    expect(net.find((n) => n.code === '4210')?.net).toBe(-50); // realized FX gain (credit)

    // Sigma AR base over invoice JE + payment JE is exactly zero for the settled invoice.
    const both = await netBaseByAccount([inv.journalEntryId!, pay.journalEntryId!]);
    expect(both.find((n) => n.subType === 'RECEIVABLE')?.net).toBe(0);

    const doc = unwrapData<{ paidAmount: string; grandTotal: string }>(await f.client.get(`/sales/documents/${inv.id}`));
    expect(Number(doc.paidAmount)).toBe(Number(doc.grandTotal));

    // reversing the receipt mirrors every line (including the FX line) and restores the invoice
    assertStatus(await f.client.post(`/treasury/payments/${pay.id}/reverse`, {}), [200, 201], 'Reverse receipt');
    const reopened = unwrapData<{ paidAmount: string }>(await f.client.get(`/sales/documents/${inv.id}`));
    expect(Number(reopened.paidAmount)).toBe(0);
    expect(
      await collectLedgerViolations({ journalEntryIds: [inv.journalEntryId!, pay.journalEntryId!], documentIds: [inv.id] }),
    ).toEqual([]);
  });

  it('M9: settling at a lower rate (3.70 vs 3.75) books a realized FX loss', async () => {
    const f = await loginAdminFixture();
    await ensureUsdRate(f);
    const usdBank = await createUsdBankAccount(f, runTag('USDB'));
    const customerId = await createCustomerFixture(f, 'FXL');
    const inv = await usdInvoice(f, customerId, '3.750000', '1000.0000');
    const pay = await receipt(f, {
      partnerId: customerId,
      bankCashAccountId: usdBank,
      currencyCode: 'USD',
      exchangeRate: '3.700000',
      amount: '1000.0000',
      allocations: [{ targetType: 'SALES_INVOICE', targetId: inv.id, allocatedAmount: '1000.0000' }],
    });
    const net = await netBaseByAccount([pay.journalEntryId!]);
    expect(net.find((n) => n.code === '5220')?.net).toBe(50); // FX loss (debit)
    expect(net.find((n) => n.code === '1120')?.net).toBe(-3750);
    const both = await netBaseByAccount([inv.journalEntryId!, pay.journalEntryId!]);
    expect(both.find((n) => n.subType === 'RECEIVABLE')?.net).toBe(0);
  });

  it('M9: a supplier payment at 3.70 against a bill booked at 3.75 relieves AP at 3.75 and books the gain', async () => {
    const f = await loginAdminFixture();
    await ensureUsdRate(f);
    const usdBank = await createUsdBankAccount(f, runTag('USDB'));
    const supplierId = await createSupplierFixture(f, 'FXAP');
    const item = await newStockItem(f, 'FXAP');
    const billRes = await f.client.post('/purchasing/documents', {
      docType: 'BILL',
      partnerId: supplierId,
      branchId: f.ctx.branchRydId,
      docDate: POSTING_DATE,
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      supplierInvoiceNo: runTag('SI'),
      lines: [{ itemId: item, uomId: f.ctx.uomPcsId, qty: '1.000000', unitPrice: '1000.0000' }],
    });
    assertStatus(billRes, [200, 201], 'Create USD bill');
    const bill = unwrapData<{ id: string }>(billRes);
    assertStatus(await f.client.post(`/purchasing/documents/${bill.id}/submit`, {}), [200, 201], 'Submit bill');
    const post = await f.client.post(`/purchasing/documents/${bill.id}/post`, {});
    assertStatus(post, [200, 201], 'Post bill');
    const billJe = unwrapData<{ journalEntryId: string }>(post).journalEntryId;

    const created = await f.client.post('/treasury/payments', {
      paymentType: 'PAYMENT',
      partnerId: supplierId,
      bankCashAccountId: usdBank,
      paymentDate: POSTING_DATE,
      paymentMethod: 'BANK_TRANSFER',
      currencyCode: 'USD',
      exchangeRate: '3.700000',
      amount: '1000.0000',
      allocations: [{ targetType: 'SUPPLIER_BILL', targetId: bill.id, allocatedAmount: '1000.0000' }],
    });
    assertStatus(created, [200, 201], 'Create supplier payment');
    const p = unwrapData<Payment>(created);
    assertStatus(await f.client.post(`/treasury/payments/${p.id}/submit`, {}), [200, 201], 'Submit');
    const posted = unwrapData<Payment>(await f.client.post(`/treasury/payments/${p.id}/post`, {}));

    const net = await netBaseByAccount([posted.journalEntryId!]);
    expect(net.find((n) => n.code === '2110')?.net).toBe(3750); // AP debited at the bill rate
    expect(net.find((n) => n.code === '1112')?.net).toBe(-3700);
    expect(net.find((n) => n.code === '4210')?.net).toBe(-50);
    const both = await netBaseByAccount([billJe, posted.journalEntryId!]);
    expect(both.find((n) => n.subType === 'PAYABLE')?.net).toBe(0);
  });

  it('B1: base-currency payments accept only exchangeRate 1 - the approval threshold cannot be dodged (create + PATCH)', async () => {
    const f = await loginAdminFixture();
    const customerId = await createCustomerFixture(f, 'B1');
    const body = {
      paymentType: 'RECEIPT',
      partnerId: customerId,
      bankCashAccountId: f.ctx.bankRydId,
      paymentDate: POSTING_DATE,
      paymentMethod: 'BANK_TRANSFER',
      amount: '50000.0000',
    };
    assertErrorEnvelope(
      await f.client.post('/treasury/payments', { ...body, exchangeRate: '0.100000' }),
      [422],
      'SAR payment with rate 0.1',
    );
    const ok = await f.client.post('/treasury/payments', { ...body, exchangeRate: '1.000000' });
    assertStatus(ok, [200, 201], 'SAR payment with rate 1');
    const draft = unwrapData<Payment>(ok);
    expect(draft.exchangeRate).toBe('1.000000');
    expect(Number(draft.baseAmount)).toBe(50000);
    assertErrorEnvelope(
      await f.client.request('PATCH', `/treasury/payments/${draft.id}`, { exchangeRate: '0.010000' }),
      [422],
      'PATCH forged rate',
    );
    // >= 10,000 base: must be routed to approval, not auto-approved
    const sub = await f.client.post(`/treasury/payments/${draft.id}/submit`, {});
    assertStatus(sub, [200, 201], 'Submit 50k');
    expect(unwrapData<Payment>(sub).status).toBe('PENDING_APPROVAL');
  });

  it('m5: a USD payment on the SAR bank account is rejected (422); an omitted currency defaults to the account currency', async () => {
    const f = await loginAdminFixture();
    await ensureUsdRate(f);
    const customerId = await createCustomerFixture(f, 'M5');
    assertErrorEnvelope(
      await f.client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customerId,
        bankCashAccountId: f.ctx.bankRydId,
        paymentDate: POSTING_DATE,
        paymentMethod: 'BANK_TRANSFER',
        currencyCode: 'USD',
        exchangeRate: '3.750000',
        amount: '100.0000',
      }),
      [422],
      'USD on SAR bank',
    );
    const usdBank = await createUsdBankAccount(f, runTag('USDB'));
    const defaulted = await f.client.post('/treasury/payments', {
      paymentType: 'RECEIPT',
      partnerId: customerId,
      bankCashAccountId: usdBank,
      paymentDate: POSTING_DATE,
      paymentMethod: 'BANK_TRANSFER',
      amount: '100.0000',
    });
    assertStatus(defaulted, [200, 201], 'Default currency from USD bank');
    expect(unwrapData<Payment>(defaulted).currencyCode).toBe('USD');
  });

  it('m2: payment / journal amounts beyond numeric(19,4) are rejected up front (400 DTO or 422), never as a database error', async () => {
    const f = await loginAdminFixture();
    await ensureUsdRate(f);
    const customerId = await createCustomerFixture(f, 'M2');
    assertErrorEnvelope(
      await f.client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customerId,
        bankCashAccountId: f.ctx.bankRydId,
        paymentDate: POSTING_DATE,
        paymentMethod: 'BANK_TRANSFER',
        amount: '1000000000000000.0000',
      }),
      [400, 422],
      'Overflowing payment amount',
    );
    // 500 trillion USD passes the DTO but its base amount (x 3.75) overflows: service-level 422
    const usdBank = await createUsdBankAccount(f, runTag('USDB'));
    assertErrorEnvelope(
      await f.client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customerId,
        bankCashAccountId: usdBank,
        paymentDate: POSTING_DATE,
        paymentMethod: 'BANK_TRANSFER',
        currencyCode: 'USD',
        exchangeRate: '3.750000',
        amount: '500000000000000.0000',
      }),
      [422],
      'Overflowing payment base amount',
    );
    const accounts = extractArray<{ id: string; code: string }>(await f.client.get('/accounting/accounts'));
    const expense = accounts.find((a) => a.code === '5210')!.id;
    const cash = accounts.find((a) => a.code === '1111')!.id;
    assertErrorEnvelope(
      await f.client.post('/accounting/journals', {
        postingDate: POSTING_DATE,
        lines: [
          { accountId: expense, currencyCode: 'USD', exchangeRate: '3.750000', debit: '500000000000000.0000', credit: '0.0000' },
          { accountId: cash, currencyCode: 'USD', exchangeRate: '3.750000', debit: '0.0000', credit: '500000000000000.0000' },
        ],
      }),
      [422],
      'Overflowing journal base amounts',
    );
    const none = await ledgerQuery('SELECT 1 FROM payment_entries WHERE base_amount >= 1000000000000000');
    expect(none).toHaveLength(0);
  });
});
