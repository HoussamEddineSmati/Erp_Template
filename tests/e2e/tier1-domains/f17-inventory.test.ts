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

interface WarehouseRecord {
  id: string;
  code: string;
  branchId: string;
}

interface BranchRecord {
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
  baseUomId: string;
}

interface StockBalanceRecord {
  warehouseId: string;
  itemId: string;
  qtyOnHand: string;
  avgUnitCost: string;
  totalValue: string;
}

interface StockLedgerRecord {
  id: string;
  voucherType: string;
  voucherId: string;
  voucherNumber: string;
  warehouseId: string;
  itemId: string;
  qtyDelta: string;
  unitCost: string;
  totalCost: string;
  balanceQty: string;
  balanceValue: string;
  isReversal?: boolean;
  reversalOfEntryId?: string | null;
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
  throw new Error(`Expected list response, got: ${JSON.stringify(payload)}`);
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

async function createStockItem(client: ErpApiClient, prefix = 'INV'): Promise<ItemRecord> {
  const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
  const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
  if (!pcs) {
    throw new Error('Seeded PCS UoM not found');
  }
  const sku = runTag(prefix).slice(0, 32);
  const res = await client.post('/master-data/items', {
    sku,
    nameEn: `Inventory Item ${sku}`,
    nameAr: `صنف مخزني ${sku}`,
    baseUomId: pcs.id,
    itemType: 'STOCK',
    standardCost: '100.0000',
    salePrice: '150.0000',
    allowNegativeStock: false,
  });
  assertStatus(res, [200, 201], 'Create stock item');
  return unwrapData<ItemRecord>(res);
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F17): modules/domains/inventory StockLedgerService, MWA & Transfers — Happy Path',
  () => {
    it('creates warehouses under RYD and JED branches and filters by branchId', async () => {
      const client = await loginAdmin();
      const branches = extractList<BranchRecord>(await client.get('/org/branches'));
      const ryd = branches.find((b) => b.code === 'RYD');
      const jed = branches.find((b) => b.code === 'JED');
      if (!ryd || !jed) {
        throw new Error('Seeded RYD/JED branches not found');
      }

      const rydCode = runTag('WHR').slice(0, 24);
      const jedCode = runTag('WHJ').slice(0, 24);

      const whRydRes = await client.post('/inventory/warehouses', {
        branchId: ryd.id,
        code: rydCode,
        nameEn: `Riyadh Sub WH ${rydCode}`,
        nameAr: `مستودع الرياض ${rydCode}`,
        isDefault: false,
      });
      assertStatus(whRydRes, [200, 201], 'Create RYD warehouse');

      const whJedRes = await client.post('/inventory/warehouses', {
        branchId: jed.id,
        code: jedCode,
        nameEn: `Jeddah Sub WH ${jedCode}`,
        nameAr: `مستودع جدة ${jedCode}`,
        isDefault: false,
      });
      assertStatus(whJedRes, [200, 201], 'Create JED warehouse');

      const listRes = await client.get(`/inventory/warehouses?branchId=${ryd.id}`);
      assertStatus(listRes, 200, 'Filter warehouses by branchId');
      const list = extractList<WarehouseRecord>(listRes);
      expect(list.some((w) => w.code === rydCode)).toBe(true);
      expect(list.some((w) => w.code === jedCode)).toBe(false);
    });

    it('records positive stock adjustment (STKA IN), initializes balance, and appends immutable ledger entry', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('Seeded WH-RYD not found');
      }
      const item = await createStockItem(client, 'STKIN');

      const adjRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-15',
        reason: 'Initial physical count',
        lines: [
          {
            itemId: item.id,
            qtyDelta: '10.000000',
            unitCost: '100.0000',
          },
        ],
      });
      assertStatus(adjRes, [200, 201], 'POST /inventory/adjustments (IN)');

      const balRes = await client.get(
        `/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`,
      );
      assertStatus(balRes, 200, 'GET /inventory/balances');
      const balances = extractList<StockBalanceRecord>(balRes);
      const bal = balances.find((b) => b.itemId === item.id && b.warehouseId === whRyd.id);
      expect(bal).toBeDefined();
      expect(bal?.qtyOnHand).toBe('10.000000');
      expect(bal?.avgUnitCost).toBe('100.0000');
      expect(bal?.totalValue).toBe('1000.0000');

      const ledgerRes = await client.get(
        `/inventory/ledger?warehouseId=${whRyd.id}&itemId=${item.id}`,
      );
      assertStatus(ledgerRes, 200, 'GET /inventory/ledger');
      const entries = extractList<StockLedgerRecord>(ledgerRes);
      expect(entries.length).toBeGreaterThanOrEqual(1);
      expect(entries[0]?.qtyDelta).toBe('10.000000');
      expect(entries[0]?.voucherNumber).toMatch(/^STKA-/);
    });

    it('recalculates Moving Weighted Average (MWA) accurately across two receipts at different costs', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('Seeded WH-RYD not found');
      }
      const item = await createStockItem(client, 'MWA');

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-15',
          reason: 'Receipt batch 1',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
        'MWA batch 1',
      );

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-16',
          reason: 'Receipt batch 2',
          lines: [
            {
              itemId: item.id,
              qtyDelta: FIXTURE_MONEY_CASES.mwaTwoReceipts.receiptQty,
              unitCost: FIXTURE_MONEY_CASES.mwaTwoReceipts.receiptUnitCost,
            },
          ],
        }),
        [200, 201],
        'MWA batch 2',
      );

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const bal = balances.find((b) => b.itemId === item.id && b.warehouseId === whRyd.id);
      expect(bal?.qtyOnHand).toBe(FIXTURE_MONEY_CASES.mwaTwoReceipts.expectedNewQty);
      expect(bal?.totalValue).toBe(FIXTURE_MONEY_CASES.mwaTwoReceipts.expectedNewValue);
      expect(bal?.avgUnitCost).toBe(FIXTURE_MONEY_CASES.mwaTwoReceipts.expectedAvgCost);
    });

    it('issues negative stock adjustment (STKA OUT) at locked MWA unit cost', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('Seeded WH-RYD not found');
      }
      const item = await createStockItem(client, 'STKOUT');

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-15',
          reason: 'Seed MWA stock 1',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
      );
      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-15',
          reason: 'Seed MWA stock 2',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '120.0000' }],
        }),
        [200, 201],
      );

      const outRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Damaged write-off',
        lines: [{ itemId: item.id, qtyDelta: '-5.000000' }],
      });
      assertStatus(outRes, [200, 201], 'STKA OUT');

      const balances = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const bal = balances.find((b) => b.itemId === item.id && b.warehouseId === whRyd.id);
      expect(bal?.qtyOnHand).toBe('15.000000');
      expect(bal?.avgUnitCost).toBe('110.0000');
      expect(bal?.totalValue).toBe('1650.0000');
    });

    it('executes inter-warehouse stock transfer (STKT) preserving MWA valuation across warehouses', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD');
      const whJed = warehouses.find((w) => w.code === 'WH-JED');
      if (!whRyd || !whJed) {
        throw new Error('Seeded WH-RYD and WH-JED not found');
      }
      const item = await createStockItem(client, 'XFER');

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-15',
          reason: 'Load source WH',
          lines: [{ itemId: item.id, qtyDelta: '10.000000', unitCost: '110.0000' }],
        }),
        [200, 201],
      );

      const xferRes = await client.post('/inventory/transfers', {
        fromWarehouseId: whRyd.id,
        toWarehouseId: whJed.id,
        postingDate: '2026-11-16',
        notes: 'Branch replenishment',
        lines: [{ itemId: item.id, qty: '4.000000' }],
      });
      assertStatus(xferRes, [200, 201], 'POST /inventory/transfers');

      const srcBal = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      ).find((b) => b.warehouseId === whRyd.id);
      const dstBal = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whJed.id}&itemId=${item.id}`),
      ).find((b) => b.warehouseId === whJed.id);

      expect(srcBal?.qtyOnHand).toBe('6.000000');
      expect(srcBal?.totalValue).toBe('660.0000');
      expect(dstBal?.qtyOnHand).toBe('4.000000');
      expect(dstBal?.avgUnitCost).toBe('110.0000');
      expect(dstBal?.totalValue).toBe('440.0000');
    });

    it('converts alternate UoM (BOX -> PCS x 12) when adjusting stock balance', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const boxUom = uoms.find((u) => u.code === 'BOX');
      if (!whRyd || !boxUom) {
        throw new Error('Seeded WH-RYD or BOX UoM not found');
      }

      const item = await createStockItem(client, 'UOMCONV');
      const adjRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Box receipt conversion test',
        lines: [
          {
            itemId: item.id,
            uomId: boxUom.id,
            qtyDelta: '1.000000',
            unitCost: '120.0000',
          },
        ],
      });
      assertStatus(adjRes, [200, 201], 'BOX -> PCS adjustment');

      const bal = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      ).find((b) => b.itemId === item.id);
      expect(bal?.qtyOnHand).toBe('12.000000');
    });

    it('reverses an adjustment voucher via append-only contra-entry and restores balance', async () => {
      const client = await loginAdmin();
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      if (!whRyd) {
        throw new Error('Seeded WH-RYD not found');
      }
      const item = await createStockItem(client, 'STKREV');

      const adjRes = await client.post('/inventory/adjustments', {
        warehouseId: whRyd.id,
        postingDate: '2026-11-16',
        reason: 'Adjustment to reverse',
        lines: [{ itemId: item.id, qtyDelta: '8.000000', unitCost: '50.0000' }],
      });
      assertStatus(adjRes, [200, 201], 'Adjustment before reversal');
      const adjData = unwrapData<{
        voucherId?: string;
        id?: string;
        voucherType?: string;
        entries?: StockLedgerRecord[];
      }>(adjRes);

      const ledgerBefore = extractList<StockLedgerRecord>(
        await client.get(`/inventory/ledger?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const originalEntry = ledgerBefore[0];
      expect(originalEntry).toBeDefined();
      const voucherId = adjData.voucherId ?? adjData.id ?? originalEntry?.voucherId;
      const voucherType = adjData.voucherType ?? originalEntry?.voucherType ?? 'STOCK_ADJUSTMENT';
      if (!voucherId) {
        throw new Error('Unable to resolve voucherId for inventory reversal');
      }

      const revRes = await client.post(
        `/inventory/vouchers/${voucherType}/${voucherId}/reverse`,
        { reason: 'Entered in error' },
      );
      assertStatus(revRes, [200, 201], 'Reverse inventory voucher');

      const ledgerAfter = extractList<StockLedgerRecord>(
        await client.get(`/inventory/ledger?warehouseId=${whRyd.id}&itemId=${item.id}`),
      );
      const contraEntry = ledgerAfter.find((e) => e.isReversal === true);
      expect(contraEntry).toBeDefined();
      expect(contraEntry?.reversalOfEntryId).toBe(originalEntry?.id);

      const bal = extractList<StockBalanceRecord>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${item.id}`),
      ).find((b) => b.itemId === item.id);
      expect(bal?.qtyOnHand).toBe('0.000000');
      expect(bal?.totalValue).toBe('0.0000');
    });
  },
);
