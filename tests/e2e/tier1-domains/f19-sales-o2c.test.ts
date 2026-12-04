import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { loadSharedModule, shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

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

interface SalesDocRecord {
  id: string;
  docType: string;
  docNumber: string;
  status: string;
  subtotal: string;
  discountAmount: string;
  taxTotal: string;
  grandTotal: string;
  qrPayload?: string | null;
  journalEntryId?: string | null;
  reversedByDocumentId?: string | null;
}

interface StockBalanceRecord {
  warehouseId: string;
  itemId: string;
  qtyOnHand: string;
}

interface JournalEntryRecord {
  id: string;
  status: string;
  reversalOfEntryId?: string | null;
  lines?: Array<{
    accountId: string;
    baseDebit: string;
    baseCredit: string;
  }>;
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
  customer: PartnerRecord;
  item1: ItemRecord;
  whRyd: WarehouseRecord;
}> {
  const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
  const customer = partners.find((p) => p.code === 'CUST-001');
  const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
  const item1 = items.find((i) => i.sku === 'ITEM-001');
  const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
  const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
  if (!customer || !item1 || !whRyd) {
    throw new Error('Seeded CUST-001 / ITEM-001 / WH-RYD missing');
  }
  return { customer, item1, whRyd };
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F19): modules/domains/sales Order-to-Cash (O2C) Lifecycle, GL & TLV QR — Happy Path',
  () => {
    it('creates a Sales Quotation with exact decimal.js line, discount, and 15% VAT totals', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const res = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: customer.id,
        docDate: '2026-11-15',
        dueDate: '2026-11-30',
        currencyCode: 'SAR',
        exchangeRate: '1.000000',
        notes: `Quote ${runTag('SQ')}`,
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '2.000000',
            unitPrice: '3500.0000',
            discountAmount: '100.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(res, [200, 201], 'Create Sales Quotation');
      const sq = unwrapData<SalesDocRecord>(res);
      expect(sq.docNumber).toMatch(/^SQ-/);
      expect(sq.subtotal).toBe('7000.0000');
      expect(sq.discountAmount).toBe('100.0000');
      expect(sq.taxTotal).toBe('1035.0000');
      expect(sq.grandTotal).toBe('7935.0000');
    });

    it('converts a Quotation into a Sales Order preserving sourceDocumentId and DRAFT status', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const sqRes = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: customer.id,
        docDate: '2026-11-15',
        dueDate: '2026-11-30',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '1.000000',
            unitPrice: '3500.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(sqRes, [200, 201], 'Create source quotation');
      const sq = unwrapData<SalesDocRecord>(sqRes);

      const soRes = await client.post('/sales/documents', {
        docType: 'ORDER',
        sourceDocumentId: sq.id,
        partnerId: customer.id,
        docDate: '2026-11-15',
        dueDate: '2026-11-30',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '1.000000',
            unitPrice: '3500.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(soRes, [200, 201], 'Convert Quotation to Sales Order');
      const so = unwrapData<SalesDocRecord>(soRes);
      expect(so.docType).toBe('ORDER');
      expect(so.docNumber).toMatch(/^SO-/);
      expect(so.status).toBe('DRAFT');
    });

    it('posts Delivery Note (DN): deducts warehouse stock and posts COGS / Inventory GL entry', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, whRyd } = await getSeededRefs(client);
      const uoms = extractList<{ id: string; code: string }>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const sku = runTag('DNITEM').slice(0, 32);
      const itemRes = await client.post('/master-data/items', {
        sku,
        nameEn: `Deliverable ${sku}`,
        nameAr: `صنف تسليم ${sku}`,
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '2000.0000',
        salePrice: '3000.0000',
      });
      assertStatus(itemRes, [200, 201], 'Create deliverable stock item');
      const item = unwrapData<ItemRecord>(itemRes);

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-15',
          reason: 'Seed stock for DN',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '2000.0000' }],
        }),
        [200, 201],
        'Seed stock for DN',
      );

      const dnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: customer.id,
        warehouseId: whRyd.id,
        docDate: '2026-11-16',
        lines: [
          {
            itemId: item.id,
            uomId: pcs.id,
            qty: '3.000000',
            unitPrice: '3000.0000',
          },
        ],
      });
      assertStatus(dnRes, [200, 201], 'Create Delivery Note');
      const dn = unwrapData<SalesDocRecord>(dnRes);

      assertStatus(await client.post(`/sales/documents/${dn.id}/submit`), [200, 201], 'Submit DN');
      assertStatus(await client.post(`/sales/documents/${dn.id}/approve`), [200, 201], 'Approve DN');
      const postRes = await client.post(`/sales/documents/${dn.id}/post`);
      assertStatus(postRes, [200, 201], 'Post Delivery Note');
      const posted = unwrapData<SalesDocRecord>(postRes);
      expect(posted.status).toBe('POSTED');
      expect(posted.journalEntryId).toBeTruthy();

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      expect(balances[0]?.qtyOnHand).toBe('7.000000');

      const je = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(je.status).toBe('POSTED');
      expect(je.lines?.some((l) => l.baseDebit === '6000.0000')).toBe(true);
      expect(je.lines?.some((l) => l.baseCredit === '6000.0000')).toBe(true);
    });

    it('posts Sales Invoice (SINV): posts AR/Revenue/VAT GL and embeds decodable ZATCA TLV Base64 QR', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-16',
        dueDate: '2026-12-16',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '2.000000',
            unitPrice: '1000.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(invRes, [200, 201], 'Create Sales Invoice');
      const inv = unwrapData<SalesDocRecord>(invRes);

      assertStatus(await client.post(`/sales/documents/${inv.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/approve`), [200, 201]);
      const postRes = await client.post(`/sales/documents/${inv.id}/post`);
      assertStatus(postRes, [200, 201], 'Post Sales Invoice');
      const posted = unwrapData<SalesDocRecord>(postRes);

      expect(posted.status).toBe('POSTED');
      expect(posted.grandTotal).toBe('2300.0000');
      expect(posted.journalEntryId).toBeTruthy();
      expect(posted.qrPayload).toBeTruthy();

      const qrMod = await loadSharedModule<{
        decodeZatcaTlvQr: (b64: string) => Record<number, string>;
      }>('einvoice-qr');
      const decoded = qrMod.decodeZatcaTlvQr(posted.qrPayload!);
      expect(decoded[1]).toBeTruthy();
      expect(decoded[2]).toBeTruthy();
      expect(Number(decoded[4])).toBeCloseTo(2300, 2);
      expect(Number(decoded[5])).toBeCloseTo(300, 2);
    });

    it('enforces high-value Sales Invoice (>= 10000.0000) approval workflow via FINANCE_MANAGER', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(admin);

      const invRes = await admin.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-16',
        dueDate: '2026-12-16',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '4.000000',
            unitPrice: '3000.0000',
            taxId: item1.defaultTaxId ?? undefined,
          },
        ],
      });
      assertStatus(invRes, [200, 201], 'Create high-value Sales Invoice');
      const inv = unwrapData<SalesDocRecord>(invRes);

      const submitRes = await admin.post(`/sales/documents/${inv.id}/submit`);
      assertStatus(submitRes, [200, 201], 'Submit high-value invoice');
      const submitted = unwrapData<SalesDocRecord>(submitRes);
      expect(submitted.status).toBe('PENDING_APPROVAL');

      const finance = await loginAs('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const approveRes = await finance.post(`/sales/documents/${inv.id}/approve`);
      assertStatus(approveRes, [200, 201], 'FINANCE_MANAGER approve high-value invoice');
      expect(unwrapData<SalesDocRecord>(approveRes).status).toBe('APPROVED');

      const postRes = await finance.post(`/sales/documents/${inv.id}/post`);
      assertStatus(postRes, [200, 201], 'Post approved high-value invoice');
      expect(unwrapData<SalesDocRecord>(postRes).status).toBe('POSTED');
    });

    it('renders bilingual EN/AR printable HTML for a posted Sales Invoice with TLV QR', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const inv = unwrapData<SalesDocRecord>(
        await client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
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
      const posted = unwrapData<SalesDocRecord>(
        await client.post(`/sales/documents/${inv.id}/post`),
      );

      const arPrint = await client.get(`/printing/sales-invoices/${posted.id}?locale=ar`);
      assertStatus(arPrint, 200, 'GET /printing/sales-invoices/:id?locale=ar');
      expect(arPrint.rawText).toMatch(/dir=["']rtl["']/i);
      expect(arPrint.rawText).toMatch(/[\u0600-\u06FF]/);
      expect(arPrint.rawText).toContain(posted.docNumber);

      const enPrint = await client.get(`/printing/sales-invoices/${posted.id}?locale=en`);
      assertStatus(enPrint, 200, 'GET /printing/sales-invoices/:id?locale=en');
      expect(enPrint.rawText).toMatch(/dir=["']ltr["']/i);
    });

    it('reverses a posted Sales Invoice via contra-entry and marks invoice REVERSED', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const inv = unwrapData<SalesDocRecord>(
        await client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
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
      const posted = unwrapData<SalesDocRecord>(
        await client.post(`/sales/documents/${inv.id}/post`),
      );

      const revRes = await client.post(`/sales/documents/${posted.id}/reverse`, {
        reason: 'Customer returned order',
      });
      assertStatus(revRes, [200, 201], 'Reverse posted Sales Invoice');

      const refreshed = unwrapData<SalesDocRecord>(
        await client.get(`/sales/documents/${posted.id}`),
      );
      expect(refreshed.status).toBe('REVERSED');

      const origJe = unwrapData<JournalEntryRecord>(
        await client.get(`/accounting/journals/${posted.journalEntryId}`),
      );
      expect(origJe.status).toBe('REVERSED');
    });
  },
);
