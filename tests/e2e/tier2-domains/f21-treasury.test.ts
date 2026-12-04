import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface AccountRecord {
  id: string;
  code: string;
  isGroup: boolean;
}

interface BankCashAccountRecord {
  id: string;
  code: string;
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
  paidAmount: string;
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
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAs(email: string, password: string): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(email, password);
  assertStatus(res, [200, 201], `Login as ${email}`);
  return client;
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F21): modules/domains/treasury Over-Allocation, Workflow & Auth Rejections — Boundary Cases',
  () => {
    it('rejects payment allocation sum exceeding payment amount', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !bankRyd) {
        throw new Error('Seeded CUST-001 / BANK-RYD missing');
      }

      const res = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        paymentMethod: 'BANK_TRANSFER',
        amount: '100.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: crypto.randomUUID(),
            allocatedAmount: '150.0000',
          },
        ],
      });
      assertErrorEnvelope(res, [400, 422], 'Allocation exceeding payment amount rejected');
    });

    it('rejects allocation exceeding target invoice open balance and leaves paidAmount unchanged', async () => {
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

      const inv = unwrapData<CommercialDocRecord>(
        await client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-17',
          dueDate: '2026-12-17',
          lines: [
            {
              itemId: item1.id,
              uomId: item1.baseUomId,
              qty: '1.000000',
              unitPrice: '1000.0000',
              taxId: item1.defaultTaxId ?? undefined,
            },
          ],
        }),
      );
      assertStatus(await client.post(`/sales/documents/${inv.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/post`), [200, 201]);

      const overPayRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        paymentMethod: 'BANK_TRANSFER',
        amount: '1200.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: inv.id,
            allocatedAmount: '1200.0000',
          },
        ],
      });
      if (overPayRes.ok) {
        const pay = unwrapData<{ id: string }>(overPayRes);
        await client.post(`/treasury/payments/${pay.id}/submit`);
        await client.post(`/treasury/payments/${pay.id}/approve`);
        const postRes = await client.post(`/treasury/payments/${pay.id}/post`);
        assertErrorEnvelope(postRes, [400, 409, 422], 'Over-allocation on payment post rejected');
      } else {
        assertErrorEnvelope(overPayRes, [400, 409, 422], 'Over-allocation rejected on create');
      }

      const refreshedInv = unwrapData<CommercialDocRecord>(
        await client.get(`/sales/documents/${inv.id}`),
      );
      expect(refreshedInv.paidAmount).toBe('0.0000');
    });

    it('rejects zero/negative payment amount and zero allocatedAmount', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !bankRyd) {
        throw new Error('Seeded CUST-001 / BANK-RYD missing');
      }

      const zeroAmtRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        amount: '0.0000',
      });
      assertErrorEnvelope(zeroAmtRes, [400, 422], 'Zero payment amount rejected');

      const negAmtRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        amount: '-10.0000',
      });
      assertErrorEnvelope(negAmtRes, [400, 422], 'Negative payment amount rejected');

      const zeroAllocRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        amount: '100.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: crypto.randomUUID(),
            allocatedAmount: '0.0000',
          },
        ],
      });
      assertErrorEnvelope(zeroAllocRes, [400, 422], 'Zero allocation amount rejected');
    });

    it('rejects mismatched paymentType vs allocation targetType and allocating to DRAFT invoice', async () => {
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

      const draftInv = unwrapData<CommercialDocRecord>(
        await client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-17',
          lines: [
            { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '500.0000' },
          ],
        }),
      );

      const mismatchRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        amount: '500.0000',
        allocations: [
          {
            targetType: 'SUPPLIER_BILL',
            targetId: crypto.randomUUID(),
            allocatedAmount: '500.0000',
          },
        ],
      });
      assertErrorEnvelope(mismatchRes, [400, 409, 422], 'RECEIPT -> SUPPLIER_BILL mismatch');

      const draftAllocRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: bankRyd.id,
        paymentDate: '2026-11-17',
        amount: '500.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: draftInv.id,
            allocatedAmount: '500.0000',
          },
        ],
      });
      if (draftAllocRes.ok) {
        const pay = unwrapData<{ id: string }>(draftAllocRes);
        await client.post(`/treasury/payments/${pay.id}/submit`);
        await client.post(`/treasury/payments/${pay.id}/approve`);
        const postRes = await client.post(`/treasury/payments/${pay.id}/post`);
        assertErrorEnvelope(postRes, [400, 409, 422], 'Allocating to DRAFT invoice rejected');
      } else {
        assertErrorEnvelope(draftAllocRes, [400, 409, 422], 'Allocating to DRAFT invoice rejected');
      }
    });

    it('rejects high-value payment (>= 10000.0000) approval missing comment or by unauthorized role', async () => {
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

      const pay = unwrapData<{ id: string }>(
        await admin.post('/treasury/payments', {
          paymentType: 'RECEIPT',
          partnerId: customer.id,
          bankCashAccountId: bankRyd.id,
          paymentDate: '2026-11-17',
          amount: '15000.0000',
        }),
      );
      assertStatus(await admin.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const unauthRes = await jeddah.post(`/treasury/payments/${pay.id}/approve`, {
        comment: 'Unauthorized attempt',
      });
      assertErrorEnvelope(unauthRes, [403], 'Unauthorized payment approval rejected');

      const finance = await loginAs('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const noCommentRes = await finance.post(`/treasury/payments/${pay.id}/approve`, {});
      assertErrorEnvelope(noCommentRes, [400, 422], 'Missing required approval comment rejected');
    });

    it('rejects bank/cash account pointing to non-leaf group GL account or duplicate code', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const accounts = extractList<AccountRecord>(await client.get('/accounting/accounts'));
      const groupAcc = accounts.find((a) => a.code === '1110' && a.isGroup);
      const leafBank = accounts.find((a) => a.code === '1112' && !a.isGroup);
      if (!groupAcc || !leafBank) {
        throw new Error('Seeded 1110/1112 accounts missing');
      }

      const groupRes = await client.post('/treasury/bank-cash-accounts', {
        code: runTag('GRPBNK').slice(0, 24),
        nameEn: 'Invalid Group Bank',
        nameAr: 'بنك تجميعي غير صالح',
        accountType: 'BANK',
        glAccountId: groupAcc.id,
        currencyCode: 'SAR',
      });
      assertErrorEnvelope(groupRes, [400, 422], 'Group GL account on bank account rejected');

      const dupRes = await client.post('/treasury/bank-cash-accounts', {
        code: 'CASH-RYD',
        nameEn: 'Duplicate Cash Box',
        nameAr: 'صندوق مكرر',
        accountType: 'CASH',
        glAccountId: leafBank.id,
        currencyCode: 'SAR',
      });
      assertErrorEnvelope(dupRes, [400, 409, 422], 'Duplicate bank/cash code rejected');
    });

    it('rejects double-reversal of Payment Entry and unauthenticated GET /treasury/payments', async () => {
      const anon = new ErpApiClient();
      const unauthRes = await anon.get('/treasury/payments');
      assertErrorEnvelope(unauthRes, [401], 'Unauthenticated GET /treasury/payments');

      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const bankAccounts = extractList<BankCashAccountRecord>(
        await client.get('/treasury/bank-cash-accounts'),
      );
      const bankRyd = bankAccounts.find((b) => b.code === 'BANK-RYD') ?? bankAccounts[0];
      if (!customer || !bankRyd) {
        throw new Error('Seeded CUST-001 / BANK-RYD missing');
      }

      const pay = unwrapData<{ id: string }>(
        await client.post('/treasury/payments', {
          paymentType: 'RECEIPT',
          partnerId: customer.id,
          bankCashAccountId: bankRyd.id,
          paymentDate: '2026-11-17',
          amount: '250.0000',
        }),
      );
      assertStatus(await client.post(`/treasury/payments/${pay.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${pay.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/treasury/payments/${pay.id}/post`), [200, 201]);

      assertStatus(
        await client.post(`/treasury/payments/${pay.id}/reverse`, { reason: 'First reversal' }),
        [200, 201],
      );
      const secondRev = await client.post(`/treasury/payments/${pay.id}/reverse`, {
        reason: 'Second reversal',
      });
      assertErrorEnvelope(secondRev, [400, 409, 422], 'Double reversal of payment rejected');
    });
  },
);
