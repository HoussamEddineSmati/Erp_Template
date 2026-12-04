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

interface WarehouseRecord {
  id: string;
  code: string;
}

interface PurchaseDocRecord {
  id: string;
  docType: string;
  docNumber: string;
  status: string;
  subtotal: string;
  taxTotal: string;
  grandTotal: string;
  journalEntryId?: string | null;
}

interface StockBalanceRecord {
  warehouseId: string;
  itemId: string;
  qtyOnHand: string;
  avgUnitCost: string;
  totalValue: string;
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
    for (const key of ['items', 'rows', 'data', 'documents']) {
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

async function getSeededRefs(client: ErpApiClient): Promise<{
  supplier: PartnerRecord;
  item1: ItemRecord;
  item3: ItemRecord;
  whRyd: WarehouseRecord;
}> {
  const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
  const supplier = partners.find((p) => p.code === 'SUPP-001');
  const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
  const item1 = items.find((i) => i.sku === 'ITEM-001');
  const item3 = items.find((i) => i.sku === 'ITEM-003');
  const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
  const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
  if (!supplier || !item1 || !item3 || !whRyd) {
    throw new Error('Seeded SUPP-001 / ITEM-001 / ITEM-003 / WH-RYD missing');
  }
  return { supplier, item1, item3, whRyd };
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F20): modules/domains/purchasing Procure-to-Pay (P2P) Lifecycle — Happy Path',
  () => {
    it('creates high-value Purchase Order (>= 5000.0000) and approves via FINANCE_MANAGER workflow', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item1 } = await getSeededRefs(admin);

      const poRes = await admin.post('/purchasing/documents', {
        docType: 'ORDER',
        partnerId: supplier.id,
        docDate: '2026-11-15',
        dueDate: '2026-12-15',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '2.000000',
            unitPrice: '3000.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(poRes, [200, 201], 'Create Purchase Order');
      const po = unwrapData<PurchaseDocRecord>(poRes);
      expect(po.docNumber).toMatch(/^PO-/);

      const subRes = await admin.post(`/purchasing/documents/${po.id}/submit`);
      assertStatus(subRes, [200, 201], 'Submit PO');
      expect(unwrapData<PurchaseDocRecord>(subRes).status).toBe('PENDING_APPROVAL');

      const finance = await loginAs('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const appRes = await finance.post(`/purchasing/documents/${po.id}/approve`);
      assertStatus(appRes, [200, 201], 'Approve PO');
      expect(unwrapData<PurchaseDocRecord>(appRes).status).toBe('APPROVED');
    });

    it('posts Goods Receipt Note (GRN): increases stock, updates MWA, and posts Dr Inventory / Cr GRNI GL', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, whRyd } = await getSeededRefs(client);
      const uoms = extractList<{ id: string; code: string }>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const sku = runTag('GRNITEM').slice(0, 32);
      const item = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku,
          nameEn: `GRN Item ${sku}`,
          nameAr: `صنف استلام ${sku}`,
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '150.0000',
          salePrice: '220.0000',
        }),
      );

      const grnRes = await client.post('/purchasing/documents', {
        docType: 'RECEIPT',
        partnerId: supplier.id,
        warehouseId: whRyd.id,
        docDate: '2026-11-16',
        lines: [
          {
            itemId: item.id,
            uomId: pcs.id,
            qty: '10.000000',
            unitPrice: '150.0000',
          },
        ],
      });
      assertStatus(grnRes, [200, 201], 'Create GRN');
      const grn = unwrapData<PurchaseDocRecord>(grnRes);

      assertStatus(await client.post(`/purchasing/documents/${grn.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/approve`), [200, 201]);
      const postRes = await client.post(`/purchasing/documents/${grn.id}/post`);
      assertStatus(postRes, [200, 201], 'Post GRN');
      const posted = unwrapData<PurchaseDocRecord>(postRes);
      expect(posted.status).toBe('POSTED');
      expect(posted.journalEntryId).toBeTruthy();

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      expect(balances[0]?.qtyOnHand).toBe('10.000000');
      expect(balances[0]?.avgUnitCost).toBe('150.0000');
      expect(balances[0]?.totalValue).toBe('1500.0000');

      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.totalDebit).toBe('1500.0000');
      expect(je.totalCredit).toBe('1500.0000');
    });

    it('posts Supplier Bill matched to GRN clearing GRNI and recording Input VAT & AP', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item1, whRyd } = await getSeededRefs(client);

      const grn = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'RECEIPT',
          partnerId: supplier.id,
          warehouseId: whRyd.id,
          docDate: '2026-11-16',
          lines: [
            {
              itemId: item1.id,
              uomId: item1.baseUomId,
              qty: '10.000000',
              unitPrice: '150.0000',
            },
          ],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/post`), [200, 201]);

      const billRes = await client.post('/purchasing/documents', {
        docType: 'BILL',
        sourceDocumentId: grn.id,
        supplierInvoiceNo: runTag('SINV-SUP'),
        partnerId: supplier.id,
        docDate: '2026-11-16',
        dueDate: '2026-12-16',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '10.000000',
            unitPrice: '150.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(billRes, [200, 201], 'Create Supplier Bill');
      const bill = unwrapData<PurchaseDocRecord>(billRes);

      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      const postBillRes = await client.post(`/purchasing/documents/${bill.id}/post`);
      assertStatus(postBillRes, [200, 201], 'Post Supplier Bill');
      const posted = unwrapData<PurchaseDocRecord>(postBillRes);
      expect(posted.status).toBe('POSTED');
      expect(posted.subtotal).toBe('1500.0000');
      expect(posted.taxTotal).toBe('225.0000');
      expect(posted.grandTotal).toBe('1725.0000');
      expect(posted.journalEntryId).toBeTruthy();
    });

    it('posts direct SERVICE Supplier Bill without creating stock ledger entries', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('SVC-BILL'),
          partnerId: supplier.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            {
              itemId: item3.id,
              uomId: item3.baseUomId,
              qty: '2.000000',
              unitPrice: '400.0000',
              taxId: item3.defaultTaxId ?? undefined,
            },
          ],
        }),
      );

      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      const posted = unwrapData<PurchaseDocRecord>(
        await client.post(`/purchasing/documents/${bill.id}/post`),
      );
      expect(posted.status).toBe('POSTED');
      expect(posted.grandTotal).toBe('920.0000');

      const ledgerEntries = extractList<{ voucherId: string }>(
        await client.get(`/inventory/ledger?itemId=${item3.id}`),
      );
      expect(ledgerEntries.some((e) => e.voucherId === posted.id)).toBe(false);
    });

    it('posts multi-currency USD Supplier Bill converting base GL lines to SAR @ 3.750000', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('USDBILL'),
          partnerId: supplier.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          currencyCode: 'USD',
          exchangeRate: FIXTURE_MONEY_CASES.fxUsdToSar.exchangeRate,
          lines: [
            {
              itemId: item3.id,
              uomId: item3.baseUomId,
              qty: '1.000000',
              unitPrice: FIXTURE_MONEY_CASES.fxUsdToSar.amount,
              taxId: null,
            },
          ],
        }),
      );

      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      const posted = unwrapData<PurchaseDocRecord>(
        await client.post(`/purchasing/documents/${bill.id}/post`),
      );
      expect(posted.status).toBe('POSTED');

      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.totalDebit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
      expect(je.totalCredit).toBe(FIXTURE_MONEY_CASES.fxUsdToSar.expectedBaseAmount);
    });

    it('reverses a posted Supplier Bill via contra journal entry and marks bill REVERSED', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('REVBILL'),
          partnerId: supplier.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            {
              itemId: item3.id,
              uomId: item3.baseUomId,
              qty: '1.000000',
              unitPrice: '500.0000',
              taxId: item3.defaultTaxId ?? undefined,
            },
          ],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      const posted = unwrapData<PurchaseDocRecord>(
        await client.post(`/purchasing/documents/${bill.id}/post`),
      );

      assertStatus(
        await client.post(`/purchasing/documents/${posted.id}/reverse`, {
          reason: 'Incorrect supplier billing',
        }),
        [200, 201],
        'Reverse Supplier Bill',
      );

      const refreshed = unwrapData<PurchaseDocRecord>(
        await client.get(`/purchasing/documents/${posted.id}`),
      );
      expect(refreshed.status).toBe('REVERSED');
      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.status).toBe('REVERSED');
    });

    it('reverses a posted GRN restoring stock balance to zero and emitting contra GL entry', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, whRyd } = await getSeededRefs(client);
      const uoms = extractList<{ id: string; code: string }>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const sku = runTag('REVGRN').slice(0, 32);
      const item = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku,
          nameEn: `Reversible GRN Item ${sku}`,
          nameAr: `صنف عكس استلام ${sku}`,
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '100.0000',
          salePrice: '150.0000',
        }),
      );

      const grn = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'RECEIPT',
          partnerId: supplier.id,
          warehouseId: whRyd.id,
          docDate: '2026-11-16',
          lines: [
            {
              itemId: item.id,
              uomId: pcs.id,
              qty: '5.000000',
              unitPrice: '100.0000',
            },
          ],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/approve`), [200, 201]);
      const posted = unwrapData<PurchaseDocRecord>(
        await client.post(`/purchasing/documents/${grn.id}/post`),
      );

      assertStatus(
        await client.post(`/purchasing/documents/${posted.id}/reverse`, {
          reason: 'Rejected goods on inspection',
        }),
        [200, 201],
        'Reverse GRN',
      );

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      expect(balances[0]?.qtyOnHand).toBe('0.000000');
      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.status).toBe('REVERSED');
    });
  },
);
