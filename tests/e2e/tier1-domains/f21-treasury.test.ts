import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import {
  FIXTURE_MONEY_CASES,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';

interface AccountRecord {
  id: string;
  code: string;
}

interface BankCashAccountRecord {
  id: string;
  code: string;
  accountType: string;
  glAccountId: string;
  currencyCode: string;
}

interface PartnerRecord {
  id: string;
  code: string;
}

interface ItemRecord {
  id: string;
  sku: string;
  baseUomId: string;
  defaultTaxId?: string | null;
}

interface CommercialDocRecord {
  id: string;
  docNumber: string;
  status: string;
  grandTotal: string;
  paidAmount: string;
}

interface PaymentEntryRecord {
  id: string;
  docNumber: string;
  paymentType: string;
  amount: string;
  baseAmount: string;
  status: string;
  journalEntryId?: string | null;
}

interface JournalEntryRecord {
  id: string;
  status: string;
  totalDebit: string;
  totalCredit: string;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'documents', 'payments']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array response, got: ${JSON.stringify(payload)}`);
}

async function loginAs(email: string, password: string): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(email, password);
  assertStatus(res, [200, 201], `Login as ${email}`);
  return client;
}

const USD_BANK_CODE = 'BANK-USD-E2E';

async function findBankAccountByCode(
  client: ErpApiClient,
  code: string,
): Promise<BankCashAccountRecord | undefined> {
  const list = extractList<BankCashAccountRecord>(
    await client.get('/treasury/bank-cash-accounts?pageSize=200'),
  );
  return list.find((b) => b.code === code);
}

/** Idempotently returns a USD bank account on the seeded leaf bank GL account 1112. */
async function ensureUsdBankAccount(client: ErpApiClient): Promise<BankCashAccountRecord> {
  const existing = await findBankAccountByCode(client, USD_BANK_CODE);
  if (existing) {
    return existing;
  }
  const accounts = extractList<AccountRecord>(
    await client.get('/accounting/accounts?pageSize=200'),
  );
  const bankGl = accounts.find((a) => a.code === '1112');
  if (!bankGl) {
    throw new Error('Seeded 1112 bank GL account missing');
  }
  const res = await client.post('/treasury/bank-cash-accounts', {
    code: USD_BANK_CODE,
    nameEn: 'USD Bank (E2E)',
    nameAr: 'حساب بنكي بالدولار',
    accountType: 'BANK',
    glAccountId: bankGl.id,
    currencyCode: 'USD',
  });
  if (res.status === 409) {
    // Concurrent suite created it first.
    const raced = await findBankAccountByCode(client, USD_BANK_CODE);
    if (raced) {
      return raced;
    }
  }
  assertStatus(res, [200, 201], 'POST /treasury/bank-cash-accounts (USD)');
  return unwrapData<BankCashAccountRecord>(res);
}

async function createPostedSalesInvoice(
  client: ErpApiClient,
  customerId: string,
  item: ItemRecord,
  unitPrice: string,
): Promise<CommercialDocRecord> {
  const created = unwrapData<CommercialDocRecord>(
    await client.post('/sales/documents', {
      docType: 'INVOICE',
      partnerId: customerId,
      docDate: '2026-11-16',
      dueDate: '2026-12-16',
      lines: [
        {
          itemId: item.id,
          uomId: item.baseUomId,
          qty: '1.000000',
          unitPrice,
          taxId: item.defaultTaxId ?? undefined,
        },
      ],
    }),
  );
  assertStatus(await client.post(`/sales/documents/${created.id}/submit`), [200, 201]);
  assertStatus(await client.post(`/sales/documents/${created.id}/approve`), [200, 201]);
  const postRes = await client.post(`/sales/documents/${created.id}/post`);
  assertStatus(postRes, [200, 201], 'Post sales invoice for payment');
  return unwrapData<CommercialDocRecord>(postRes);
}

async function createPostedSupplierBill(
  client: ErpApiClient,
  supplierId: string,
  item: ItemRecord,
  unitPrice: string,
): Promise<CommercialDocRecord> {
  const created = unwrapData<CommercialDocRecord>(
    await client.post('/purchasing/documents', {
      docType: 'BILL',
      supplierInvoiceNo: runTag('SBILL'),
      partnerId: supplierId,
      docDate: '2026-11-16',
      dueDate: '2026-12-16',
      lines: [
        {
          itemId: item.id,
          uomId: item.baseUomId,
          qty: '1.000000',
          unitPrice,
          taxId: item.defaultTaxId ?? undefined,
        },
      ],
    }),
  );
  assertStatus(await client.post(`/purchasing/documents/${created.id}/submit`), [200, 201]);
  assertStatus(await client.post(`/purchasing/documents/${created.id}/approve`), [200, 201]);
  const postRes = await client.post(`/purchasing/documents/${created.id}/post`);
  assertStatus(postRes, [200, 201], 'Post supplier bill for payment');
  return unwrapData<CommercialDocRecord>(postRes);
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F21): modules/domains/treasury Bank/Cash, Payments & Allocations — Happy Path',
  () => {
    it('creates a Bank/Cash account linked to leaf GL account 1112 and lists it', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const bankGl = accounts.find((a) => a.code === '1112');
      if (!bankGl) {
        throw new Error('Seeded 1112 bank GL account missing');
      }

      const code = runTag('BNK').slice(0, 24);
      const createRes = await client.post('/treasury/bank-cash-accounts', {
        code,
        nameEn: `Reserve Bank ${code}`,
        nameAr: `حساب احتياطي ${code}`,
        accountType: 'BANK',
        glAccountId: bankGl.id,
        currencyCode: 'SAR',
        bankName: 'Al-Rajhi Bank',
        iban: 'SA4420000001234567891234',
      });
      assertStatus(createRes, [200, 201], 'POST /treasury/bank-cash-accounts');
      const created = unwrapData<BankCashAccountRecord>(createRes);
      expect(created.code).toBe(code);
      expect(created.glAccountId).toBe(bankGl.id);

      const listRes = await client.get('/treasury/bank-cash-accounts');
      assertStatus(listRes, 200, 'GET /treasury/bank-cash-accounts');
      const list = extractList<BankCashAccountRecord>(listRes);
      expect(list.some((b) => b.code === code)).toBe(true);
    });

    it('posts Customer Receipt (RECEIPT) fully settling a posted Sales Invoice and posting AR/Bank GL', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !item1 || !bankRyd) {
        throw new Error('Seeded CUST-001 / ITEM-001 / BANK-RYD missing');
      }

      const invoice = await createPostedSalesInvoice(client, customer.id, item1, '1000.0000');
      expect(invoice.grandTotal).toBe('1150.0000');

      const payRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        paymentMethod: 'BANK_TRANSFER',
        referenceNo: runTag('TXN'),
        amount: '1150.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: invoice.id,
            allocatedAmount: '1150.0000',
          },
        ],
      });
      assertStatus(payRes, [200, 201], 'Create Customer Receipt');
      const payment = unwrapData<PaymentEntryRecord>(payRes);

      assertStatus(await client.post(`/treasury/payments/${payment.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${payment.id}/approve`), [200, 201]);
      const postRes = await client.post(`/treasury/payments/${payment.id}/post`);
      assertStatus(postRes, [200, 201], 'Post Customer Receipt');
      const posted = unwrapData<PaymentEntryRecord>(postRes);
      expect(posted.status).toBe('POSTED');
      expect(posted.docNumber).toMatch(/^PAY-/);
      expect(posted.journalEntryId).toBeTruthy();

      const updatedInv = unwrapData<CommercialDocRecord>(
        await client.get(`/sales/documents/${invoice.id}`),
      );
      expect(updatedInv.paidAmount).toBe('1150.0000');
    });

    it('supports partial receipts settling a Sales Invoice across two separate Payment Entries', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !item1 || !bankRyd) {
        throw new Error('Seeded references missing');
      }

      const invoice = await createPostedSalesInvoice(client, customer.id, item1, '1000.0000');

      for (const amt of ['500.0000', '650.0000']) {
        const pay = unwrapData<PaymentEntryRecord>(
          await client.post('/treasury/payments', {
            paymentType: 'RECEIPT',
            partnerId: customer.id,
            bankCashAccountId: bankRyd.id,
            paymentDate: '2026-11-17',
            paymentMethod: 'BANK_TRANSFER',
            amount: amt,
            allocations: [
              { targetType: 'SALES_INVOICE', targetId: invoice.id, allocatedAmount: amt },
            ],
          }),
        );
        assertStatus(await client.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);
        assertStatus(await client.post(`/treasury/payments/${pay.id}/approve`), [200, 201]);
        assertStatus(await client.post(`/treasury/payments/${pay.id}/post`), [200, 201]);
      }

      const finalInv = unwrapData<CommercialDocRecord>(
        await client.get(`/sales/documents/${invoice.id}`),
      );
      expect(finalInv.paidAmount).toBe('1150.0000');
    });

    it('posts Supplier Payment (PAYMENT) settling a posted Supplier Bill and posting AP/Bank GL', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const supplier = partners.find((p) => p.code === 'SUPP-001');
      const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
      const item3 = items.find((i) => i.sku === 'ITEM-003');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!supplier || !item3 || !bankRyd) {
        throw new Error('Seeded SUPP-001 / ITEM-003 / BANK-RYD missing');
      }

      const bill = await createPostedSupplierBill(client, supplier.id, item3, '1500.0000');
      expect(bill.grandTotal).toBe('1725.0000');

      const pay = unwrapData<PaymentEntryRecord>(
        await client.post('/treasury/payments', {
          paymentType: 'PAYMENT',
          partnerId: supplier.id,
          bankCashAccountId: bankRyd.id,
          paymentDate: '2026-11-17',
          paymentMethod: 'BANK_TRANSFER',
          amount: '1725.0000',
          allocations: [
            { targetType: 'SUPPLIER_BILL', targetId: bill.id, allocatedAmount: '1725.0000' },
          ],
        }),
      );
      assertStatus(await client.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${pay.id}/approve`), [200, 201]);
      const posted = unwrapData<PaymentEntryRecord>(
        await client.post(`/treasury/payments/${pay.id}/post`),
      );
      expect(posted.status).toBe('POSTED');
      expect(posted.journalEntryId).toBeTruthy();

      const updatedBill = unwrapData<CommercialDocRecord>(
        await client.get(`/purchasing/documents/${bill.id}`),
      );
      expect(updatedBill.paidAmount).toBe('1725.0000');
    });

    it('posts multi-currency USD payment converting baseAmount to SAR @ 3.750000', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }
      // Payment currency must equal the bank/cash account currency, so a USD receipt needs a
      // USD bank account (created idempotently, linked to the seeded leaf bank GL 1112).
      const bankUsd = await ensureUsdBankAccount(client);

      const pay = unwrapData<PaymentEntryRecord>(
        await client.post('/treasury/payments', {
          paymentType: 'RECEIPT',
          partnerId: customer.id,
          bankCashAccountId: bankUsd.id,
          paymentDate: '2026-11-17',
          paymentMethod: 'BANK_TRANSFER',
          currencyCode: 'USD',
          exchangeRate: FIXTURE_MONEY_CASES.fxUsdToSar.exchangeRate,
          amount: FIXTURE_MONEY_CASES.fxUsdToSar.amount,
          memo: 'USD advance receipt',
        }),
      );
      assertStatus(await client.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${pay.id}/approve`), [200, 201]);
      const posted = unwrapData<PaymentEntryRecord>(
        await client.post(`/treasury/payments/${pay.id}/post`),
      );

      expect(posted.baseAmount).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.totalDebit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
      expect(je.totalCredit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
    });

    it('enforces high-value Payment (>= 10000.0000) approval with mandatory comment via FINANCE_MANAGER', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await admin.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await admin.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !bankRyd) {
        throw new Error('Seeded CUST-001 / BANK-RYD missing');
      }

      const pay = unwrapData<PaymentEntryRecord>(
        await admin.post('/treasury/payments', {
          paymentType: 'RECEIPT',
          partnerId: customer.id,
          bankCashAccountId: bankRyd.id,
          paymentDate: '2026-11-17',
          paymentMethod: 'BANK_TRANSFER',
          amount: '15000.0000',
          memo: 'High-value customer deposit',
        }),
      );

      const subRes = await admin.post(`/treasury/payments/${pay.id}/submit`);
      assertStatus(subRes, [200, 201]);
      expect(unwrapData<PaymentEntryRecord>(subRes).status).toBe('PENDING_APPROVAL');

      const finance = await loginAs('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const appRes = await finance.post(`/treasury/payments/${pay.id}/approve`, {
        comment: 'Verified incoming wire settlement',
      });
      assertStatus(appRes, [200, 201], 'Approve high-value payment with comment');
      expect(unwrapData<PaymentEntryRecord>(appRes).status).toBe('APPROVED');

      const postRes = await finance.post(`/treasury/payments/${pay.id}/post`);
      assertStatus(postRes, [200, 201], 'Post approved high-value payment');
      expect(unwrapData<PaymentEntryRecord>(postRes).status).toBe('POSTED');
    });

    it('reverses a posted Payment Entry restoring open invoice paidAmount and posting contra GL', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !item1 || !bankRyd) {
        throw new Error('Seeded references missing');
      }

      const invoice = await createPostedSalesInvoice(client, customer.id, item1, '1000.0000');
      const pay = unwrapData<PaymentEntryRecord>(
        await client.post('/treasury/payments', {
          paymentType: 'RECEIPT',
          partnerId: customer.id,
          bankCashAccountId: bankRyd.id,
          paymentDate: '2026-11-17',
          paymentMethod: 'BANK_TRANSFER',
          amount: '1150.0000',
          allocations: [
            { targetType: 'SALES_INVOICE', targetId: invoice.id, allocatedAmount: '1150.0000' },
          ],
        }),
      );
      assertStatus(await client.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${pay.id}/approve`), [200, 201]);
      const posted = unwrapData<PaymentEntryRecord>(
        await client.post(`/treasury/payments/${pay.id}/post`),
      );

      const revRes = await client.post(`/treasury/payments/${posted.id}/reverse`, {
        reason: 'Bounced bank transfer',
      });
      assertStatus(revRes, [200, 201], 'Reverse Payment Entry');

      const refreshedPay = unwrapData<PaymentEntryRecord>(
        await client.get(`/treasury/payments/${posted.id}`),
      );
      expect(refreshedPay.status).toBe('REVERSED');

      const restoredInv = unwrapData<CommercialDocRecord>(
        await client.get(`/sales/documents/${invoice.id}`),
      );
      expect(restoredInv.paidAmount).toBe('0.0000');

      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.status).toBe('REVERSED');
    });
  },
);
