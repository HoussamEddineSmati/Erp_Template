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

interface SalesDocRecord {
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
  whRyd: WarehouseRecord;
}> {
  const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
  const customer = partners.find((p) => p.code === 'CUST-001');
  const supplier = partners.find((p) => p.code === 'SUPP-001');
  const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
  const item1 = items.find((i) => i.sku === 'ITEM-001');
  const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
  const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
  if (!customer || !supplier || !item1 || !whRyd) {
    throw new Error('Seeded CUST-001 / SUPP-001 / ITEM-001 / WH-RYD missing');
  }
  return { customer, supplier, item1, whRyd };
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F19): modules/domains/sales O2C Validation, Scope & Lifecycle Rejections — Boundary Cases',
  () => {
    it('rejects posting Delivery Note when warehouse stock is insufficient', async () => {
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

      const emptyItem = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku: runTag('EMPTYDN').slice(0, 32),
          nameEn: 'Zero Stock Item',
          nameAr: 'صنف بدون رصيد',
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '100.0000',
          salePrice: '150.0000',
          allowNegativeStock: false,
        }),
      );

      const dn = unwrapData<SalesDocRecord>(
        await client.post('/sales/documents', {
          docType: 'DELIVERY',
          partnerId: customer.id,
          warehouseId: whRyd.id,
          docDate: '2026-11-16',
          lines: [{ itemId: emptyItem.id, uomId: pcs.id, qty: '5.000000', unitPrice: '150.0000' }],
        }),
      );
      assertStatus(await client.post(`/sales/documents/${dn.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${dn.id}/approve`), [200, 201]);

      const postRes = await client.post(`/sales/documents/${dn.id}/post`);
      assertErrorEnvelope(postRes, [400, 409, 422], 'Insufficient stock on Delivery Note post');

      const refreshed = unwrapData<SalesDocRecord>(await client.get(`/sales/documents/${dn.id}`));
      expect(refreshed.status).not.toBe('POSTED');
    });

    it('rejects illegal lifecycle jump DRAFT -> POSTED directly and actions on REVERSED invoice', async () => {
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
            { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '500.0000' },
          ],
        }),
      );

      const directPostRes = await client.post(`/sales/documents/${inv.id}/post`);
      assertErrorEnvelope(directPostRes, [400, 409, 422], 'Illegal DRAFT -> POSTED jump');

      assertStatus(await client.post(`/sales/documents/${inv.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/post`), [200, 201]);
      assertStatus(
        await client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'Lifecycle lock test' }),
        [200, 201],
      );

      const submitReversedRes = await client.post(`/sales/documents/${inv.id}/submit`);
      assertErrorEnvelope(submitReversedRes, [400, 409, 422], 'Illegal REVERSED -> SUBMIT');

      const postReversedRes = await client.post(`/sales/documents/${inv.id}/post`);
      assertErrorEnvelope(postReversedRes, [400, 409, 422], 'Illegal REVERSED -> POST');
    });

    it('rejects unauthorized jeddah@erp.local user approving high-value Sales Invoice (>= 10000.0000) with HTTP 403', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(admin);

      const inv = unwrapData<SalesDocRecord>(
        await admin.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            { itemId: item1.id, uomId: item1.baseUomId, qty: '5.000000', unitPrice: '3000.0000' },
          ],
        }),
      );
      assertStatus(await admin.post(`/sales/documents/${inv.id}/submit`), [200, 201]);

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const appRes = await jeddah.post(`/sales/documents/${inv.id}/approve`);
      assertErrorEnvelope(appRes, [403, 404], 'Unauthorized APPROVE on high-value invoice');
    });

    it('enforces branch scope isolation blocking jeddah@erp.local from reading RYD-branch Sales Invoice', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(admin);

      const rydInv = unwrapData<SalesDocRecord>(
        await admin.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-16',
          dueDate: '2026-12-16',
          lines: [
            { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '500.0000' },
          ],
        }),
      );

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const fetchRes = await jeddah.get(`/sales/documents/${rydInv.id}`);
      assertErrorEnvelope(fetchRes, [403, 404], 'Cross-branch RYD invoice access from JED');
    });

    it('rejects supplier-only partner (SUPP-001) and dueDate < docDate on Sales Document', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, supplier, item1 } = await getSeededRefs(client);

      const suppRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: supplier.id,
        docDate: '2026-11-16',
        dueDate: '2026-12-16',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '100.0000' },
        ],
      });
      assertErrorEnvelope(suppRes, [400, 422], 'SUPPLIER partner on Sales Document rejected');

      const badDateRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-20',
        dueDate: '2026-11-01',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '100.0000' },
        ],
      });
      assertErrorEnvelope(badDateRes, [400, 422], 'dueDate < docDate rejected');
    });

    it('rejects zero qty, negative unitPrice, and discountAmount exceeding line subtotal', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const { customer, item1 } = await getSeededRefs(client);

      const zeroQtyRes = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: customer.id,
        docDate: '2026-11-16',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '0.000000', unitPrice: '100.0000' },
        ],
      });
      assertErrorEnvelope(zeroQtyRes, [400, 422], 'Zero qty on sales line');

      const negPriceRes = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: customer.id,
        docDate: '2026-11-16',
        lines: [
          { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '-50.0000' },
        ],
      });
      assertErrorEnvelope(negPriceRes, [400, 422], 'Negative unitPrice on sales line');

      const overDiscRes = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: customer.id,
        docDate: '2026-11-16',
        lines: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            qty: '1.000000',
            unitPrice: '100.0000',
            discountAmount: '150.0000',
          },
        ],
      });
      assertErrorEnvelope(overDiscRes, [400, 422], 'Discount exceeding line subtotal rejected');
    });

    it('rejects PATCH mutation after POSTED and double-reversal of a Sales Invoice', async () => {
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
            { itemId: item1.id, uomId: item1.baseUomId, qty: '1.000000', unitPrice: '500.0000' },
          ],
        }),
      );
      assertStatus(await client.post(`/sales/documents/${inv.id}/submit`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/approve`), [200, 201]);
      assertStatus(await client.post(`/sales/documents/${inv.id}/post`), [200, 201]);

      const patchPostedRes = await client.patch(`/sales/documents/${inv.id}`, {
        notes: 'Illegal post-posting edit',
      });
      assertErrorEnvelope(patchPostedRes, [400, 404, 405, 409, 422], 'PATCH posted sales invoice');

      assertStatus(
        await client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'First reversal' }),
        [200, 201],
      );
      const secondRevRes = await client.post(`/sales/documents/${inv.id}/reverse`, {
        reason: 'Second reversal',
      });
      assertErrorEnvelope(secondRevRes, [400, 409, 422], 'Double reversal of Sales Invoice');
    });
  },
);
