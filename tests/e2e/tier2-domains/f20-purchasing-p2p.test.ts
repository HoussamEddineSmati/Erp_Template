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
  status: string;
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
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAs(email: string, password: string): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(email, password);
  assertStatus(res, [200, 201], `Login as ${email}`);
  return client;
}

async function getSeededRefs(client: ErpApiClient): Promise<{
  customer: PartnerRecord;
  supplier: PartnerRecord;
  item1: ItemRecord;
  item3: ItemRecord;
  whRyd: WarehouseRecord;
}> {
  const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
  const customer = partners.find((p) => p.code === 'CUST-001');
  const supplier = partners.find((p) => p.code === 'SUPP-001');
  const items = extractList<ItemRecord>(await client.get('/master-data/items?pageSize=50'));
  const item1 = items.find((i) => i.sku === 'ITEM-001');
  const item3 = items.find((i) => i.sku === 'ITEM-003');
  const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
  const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
  if (!customer || !supplier || !item1 || !item3 || !whRyd) {
    throw new Error('Seeded CUST-001 / SUPP-001 / ITEM-001 / ITEM-003 / WH-RYD missing');
  }
  return { customer, supplier, item1, item3, whRyd };
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F20): modules/domains/purchasing P2P Validation, Negative Reversal & Auth — Boundary Cases',
  () => {
    it('rejects customer-only partner (CUST-001) on Purchase Document', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const res = await client.post('/purchasing/documents', {
        docType: 'ORDER',
        partnerId: customer.id,
        docDate: '2026-11-16',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '100.0000' },
        ],
      });
      assertErrorEnvelope(res, [400, 422], 'CUSTOMER partner on Purchase Document rejected');
    });

    it('rejects unauthorized jeddah@erp.local approving high-value Purchase Order (>= 5000.0000)', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item1 } = await getSeededRefs(admin);

      const po = unwrapData<PurchaseDocRecord>(
        await admin.post('/purchasing/documents', {
          docType: 'ORDER',
          partnerId: supplier.id,
          docDate: '2026-11-16',
          lines: [
            { itemId: item1.id, uomId: item1.baseUomId, qty: '2.000000', unitPrice: '3000.0000' },
          ],
        }),
      );
      assertStatus(await admin.post(`/purchasing/documents/${po.id}/submit`), [200, 201]);

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const appRes = await jeddah.post(`/purchasing/documents/${po.id}/approve`);
      assertErrorEnvelope(appRes, [403], 'Unauthorized APPROVE on PO');
    });

    it('rejects empty lines array and dueDate < docDate on Purchase Document', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item1 } = await getSeededRefs(client);

      const emptyLinesRes = await client.post('/purchasing/documents', {
        docType: 'ORDER',
        partnerId: supplier.id,
        docDate: '2026-11-16',
        lines: [],
      });
      assertErrorEnvelope(emptyLinesRes, [400, 422], 'Empty purchase lines rejected');

      const badDatesRes = await client.post('/purchasing/documents', {
        docType: 'BILL',
        partnerId: supplier.id,
        docDate: '2026-11-20',
        dueDate: '2026-11-01',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '100.0000' },
        ],
      });
      assertErrorEnvelope(badDatesRes, [400, 422], 'Purchase dueDate < docDate rejected');
    });

    it('rejects posting Supplier Bill in closed/out-of-FY fiscal period and preserves non-POSTED status', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('CLOSEDBILL'),
          partnerId: supplier.id,
          docDate: '2020-05-10',
          dueDate: '2020-06-10',
          lines: [
            { itemId: item3.id, uomId: item3.baseUomId, qty: '1.000000', unitPrice: '400.0000' },
          ],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);

      const postRes = await client.post(`/purchasing/documents/${bill.id}/post`);
      assertErrorEnvelope(postRes, [400, 409, 422], 'Bill post outside open fiscal period');
      const refreshed = unwrapData<PurchaseDocRecord>(
        await client.get(`/purchasing/documents/${bill.id}`),
      );
      expect(refreshed.status).not.toBe('POSTED');
    });

    it('rejects reversing a GRN after subsequent stock issue would cause negative stock', async () => {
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

      const item = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku: runTag('GRNNEG').slice(0, 32),
          nameEn: 'GRN Issue Lock Item',
          nameAr: 'صنف مقفل بالصرف',
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '100.0000',
          salePrice: '150.0000',
          allowNegativeStock: false,
        }),
      );

      const grn = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'RECEIPT',
          partnerId: supplier.id,
          warehouseId: whRyd.id,
          docDate: '2026-11-16',
          lines: [{ itemId: item.id, uomId: pcs.id, qty: '5.000000', unitPrice: '100.0000' }],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${grn.id}/post`), [200, 201]);

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-16',
          reason: 'Consume part of GRN stock',
          lines: [{ itemId: item.id, qtyDelta: '-4.000000' }],
        }),
        [200, 201],
      );

      const revRes = await client.post(`/purchasing/documents/${grn.id}/reverse`, {
        reason: 'Attempt invalid negative reversal',
      });
      assertErrorEnvelope(revRes, [400, 409, 422], 'GRN reversal causing negative stock rejected');
    });

    it('rejects illegal purchase lifecycle jump DRAFT -> POSTED and PATCH on POSTED bill', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('JUMP'),
          partnerId: supplier.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            { itemId: item3.id, uomId: item3.baseUomId, qty: '1.000000', unitPrice: '400.0000' },
          ],
        }),
      );

      const jumpRes = await client.post(`/purchasing/documents/${bill.id}/post`);
      assertErrorEnvelope(jumpRes, [400, 409, 422], 'Illegal DRAFT -> POSTED on Supplier Bill');

      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/post`), [200, 201]);

      const patchRes = await client.patch(`/purchasing/documents/${bill.id}`, {
        notes: 'Tampering posted bill',
      });
      assertErrorEnvelope(patchRes, [400, 404, 405, 409, 422], 'PATCH posted Supplier Bill');
    });

    it('rejects double-reversal of an already REVERSED Supplier Bill', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { supplier, item3 } = await getSeededRefs(client);

      const bill = unwrapData<PurchaseDocRecord>(
        await client.post('/purchasing/documents', {
          docType: 'BILL',
          supplierInvoiceNo: runTag('DBLREV'),
          partnerId: supplier.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            { itemId: item3.id, uomId: item3.baseUomId, qty: '1.000000', unitPrice: '400.0000' },
          ],
        }),
      );
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/purchasing/documents/${bill.id}/post`), [200, 201]);

      assertStatus(
        await client.post(`/purchasing/documents/${bill.id}/reverse`, { reason: 'First reversal' }),
        [200, 201],
      );
      const secondRevRes = await client.post(`/purchasing/documents/${bill.id}/reverse`, {
        reason: 'Second reversal',
      });
      assertErrorEnvelope(secondRevRes, [400, 409, 422], 'Double reversal of Supplier Bill');
    });
  },
);
