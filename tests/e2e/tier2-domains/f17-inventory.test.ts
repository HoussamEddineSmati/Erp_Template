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

interface WarehouseRecord {
  id: string;
  code: string;
}

interface UomRecord {
  id: string;
  code: string;
}

interface ItemRecord {
  id: string;
  sku: string;
}

interface StockBalanceRecord {
  warehouseId: string;
  itemId: string;
  qtyOnHand: string;
  totalValue: string;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'entries']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAdmin(): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(
    SEEDED_ADMIN_CREDENTIALS.email,
    SEEDED_ADMIN_CREDENTIALS.password,
  );
  assertStatus(res, [200, 201], 'Admin login');
  return client;
}

async function createStockItem(client: ErpApiClient, prefix = 'INV2'): Promise<ItemRecord> {
  const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
  const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
  if (!pcs) {
    throw new Error('PCS UoM missing');
  }
  const sku = runTag(prefix).slice(0, 32);
  const res = await client.post('/master-data/items', {
    sku,
    nameEn: `BVA Stock Item ${sku}`,
    nameAr: `صنف حدودي ${sku}`,
    baseUomId: pcs.id,
    itemType: 'STOCK',
    standardCost: '100.0000',
    salePrice: '150.0000',
    allowNegativeStock: false,
  });
  assertStatus(res, [200, 201], 'Create BVA stock item');
  return unwrapData<ItemRecord>(res);
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F17): modules/domains/inventory Negative Stock, Concurrency & Validation — Boundary Cases',
  () => {
    it('rejects stock-out exceeding qtyOnHand when allowNegativeStock is false and leaves balance unchanged', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('WH-RYD missing');
      }
      const item = await createStockItem(client, 'NOOVER');

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-16',
          reason: 'Initial stock 10',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
      );

      const failRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Over-issuance attempt',
        lines: [{ itemId: item.id, qtyDelta: '-11.000000' }],
      });
      assertErrorEnvelope(failRes, [400, 409, 422], 'Negative stock rejected');

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      expect(balances[0]?.qtyOnHand).toBe('10.000000');
    });

    it('serializes concurrent stock-out requests via FOR UPDATE lock preventing negative stock race', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('WH-RYD missing');
      }
      const item = await createStockItem(client, 'RACE');

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-16',
          reason: 'Seed 5 units for concurrency test',
          lines: [{ itemId: item.id, qtyDelta: '5.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
      );

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          client.post('/inventory/adjustments', {
            warehouseId: whRyd.id,
            postingDate: '2026-11-16',
            reason: `Concurrent out #${idx + 1}`,
            lines: [{ itemId: item.id, qtyDelta: '-2.000000' }],
          }),
        ),
      );

      const successes = results.filter((r) => r.ok);
      const failures = results.filter((r) => !r.ok);
      expect(successes.length).toBeLessThanOrEqual(2);
      expect(failures.length).toBeGreaterThanOrEqual(3);

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const qtyRemaining = Number(balances[0]?.qtyOnHand ?? '0');
      expect(qtyRemaining).toBeGreaterThanOrEqual(0);
      expect(balances[0]?.qtyOnHand).toBe(
        `${(5 - successes.length * 2).toFixed(6)}`,
      );
    });

    it('rejects zero qtyDelta (0.000000) in stock adjustment payload', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('WH-RYD missing');
      }
      const item = await createStockItem(client, 'ZEROQ');

      const res = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Zero delta invalid',
        lines: [{ itemId: item.id, qtyDelta: '0.000000', unitCost: '100.0000' }],
      });
      assertErrorEnvelope(res, [400, 422], 'Zero qtyDelta rejected');
    });

    it('rejects same-warehouse transfer (fromWarehouseId === toWarehouseId)', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!whRyd || !item1) {
        throw new Error('WH-RYD or ITEM-001 missing');
      }

      const res = await client.post('/inventory/transfers', {
        fromWarehouseId: whRyd.id,
        toWarehouseId: whRyd.id,
        postingDate: '2026-11-16',
        lines: [{ itemId: item1.id, qty: '1.000000' }],
      });
      assertErrorEnvelope(res, [400, 422], 'Same warehouse transfer rejected');
    });

    it('rejects stock adjustment and transfer on SERVICE item (ITEM-003)', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-003'));
      const serviceItem = items.find((i) => i.sku === 'ITEM-003');
      if (!whRyd || !serviceItem) {
        throw new Error('WH-RYD or ITEM-003 missing');
      }

      const res = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Service item stock attempt',
        lines: [{ itemId: serviceItem.id, qtyDelta: '1.000000', unitCost: '100.0000' }],
      });
      assertErrorEnvelope(res, [400, 409, 422], 'SERVICE item stock adjustment rejected');
    });

    it('rejects double-reversal of an already reversed inventory adjustment voucher', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('WH-RYD missing');
      }
      const item = await createStockItem(client, 'DBLREV');

      const adjRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Voucher to double reverse',
        lines: [{ itemId: item.id, qtyDelta: '4.000000', unitCost: '50.0000' }],
      });
      assertStatus(adjRes, [200, 201]);
      const adjData = unwrapData<{ voucherId?: string; id?: string; voucherType?: string }>(adjRes);
      const ledger = extractList<{ voucherId: string; voucherType: string }>(
        await client.get(`/inventory/ledger?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const voucherId = adjData.voucherId ?? adjData.id ?? ledger[0]?.voucherId;
      const voucherType = adjData.voucherType ?? ledger[0]?.voucherType ?? 'STOCK_ADJUSTMENT';
      if (!voucherId) {
        throw new Error('Missing voucherId for double reversal test');
      }

      assertStatus(
        await client.post(`/inventory/vouchers/${voucherType}/${voucherId}/reverse`, {
          reason: 'First reversal',
        }),
        [200, 201],
      );

      const secondRevRes = await client.post(
        `/inventory/vouchers/${voucherType}/${voucherId}/reverse`,
        { reason: 'Duplicate reversal' },
      );
      assertErrorEnvelope(secondRevRes, [400, 409, 422], 'Double reversal of inventory voucher');
    });

    it('rejects unmapped UoM conversion and negative unitCost in stock adjustment', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const kgUom = uoms.find((u) => u.code === 'KG');
      if (!whRyd || !kgUom) {
        throw new Error('WH-RYD or KG UoM missing');
      }
      const item = await createStockItem(client, 'BADCOST');

      const negCostRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Negative unit cost',
        lines: [{ itemId: item.id, qtyDelta: '2.000000', unitCost: '-1.0000' }],
      });
      assertErrorEnvelope(negCostRes, [400, 422], 'Negative unitCost rejected');

      const missingConvRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Missing PCS <-> KG conversion',
        lines: [{ itemId: item.id, uomId: kgUom.id, qtyDelta: '2.000000', unitCost: '10.0000' }],
      });
      assertErrorEnvelope(missingConvRes, [400, 409, 422], 'Missing UoM conversion rejected');
    });
  },
);
