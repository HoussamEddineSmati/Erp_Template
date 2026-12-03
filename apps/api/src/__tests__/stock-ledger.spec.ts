import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  companies,
  stockBalances,
  stockLedgerEntries,
  uomConversions,
} from '@erp/database';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import type { AuditService } from '../modules/core/audit/audit.service';
import type { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import { StockLedgerService } from '../modules/domains/inventory/stock-ledger.service';
import type { WarehousesService } from '../modules/domains/inventory/warehouses.service';
import { MasterDataService } from '../modules/domains/master-data/master-data.service';

interface HarnessState {
  company: { id: string; allowNegativeStock: boolean };
  items: Map<
    string,
    {
      id: string;
      companyId: string;
      sku: string;
      baseUomId: string;
      itemType: 'STOCK' | 'SERVICE';
      standardCost: string;
      allowNegativeStock: boolean;
    }
  >;
  warehouses: Map<
    string,
    { id: string; companyId: string; branchId: string; code: string }
  >;
  conversions: Array<{
    companyId: string;
    fromUomId: string;
    toUomId: string;
    conversionFactor: string;
    isActive: boolean;
  }>;
  balances: Array<{
    id: string;
    companyId: string;
    warehouseId: string;
    itemId: string;
    qtyOnHand: string;
    avgUnitCost: string;
    totalValue: string;
    updatedAt: Date;
  }>;
  ledger: Array<typeof stockLedgerEntries.$inferSelect>;
  lockOrder: Array<{ warehouseId: string; itemId: string }>;
  lockEvents: string[];
  seqCounter: number;
}

function extractSqlTextAndParams(queryObj: unknown): {
  text: string;
  params: unknown[];
} {
  const params: unknown[] = [];
  const chunks: string[] = [];

  function walk(node: unknown) {
    if (node === null || node === undefined) return;
    if (
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      params.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as { value?: unknown; queryChunks?: unknown[] };
      if (Array.isArray(rec.queryChunks)) {
        for (const c of rec.queryChunks) walk(c);
        return;
      }
      if (Array.isArray(rec.value)) {
        chunks.push((rec.value as string[]).join(''));
        return;
      }
    }
    params.push(node);
  }

  walk(queryObj);
  return { text: chunks.join(' '), params };
}

function extractEqParams(whereNode: unknown): unknown[] {
  const vals: unknown[] = [];
  function walk(node: unknown) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n);
      return;
    }
    const rec = node as {
      queryChunks?: unknown[];
      value?: unknown;
      encoder?: unknown;
    };
    if (Array.isArray(rec.queryChunks)) {
      for (const c of rec.queryChunks) walk(c);
      return;
    }
    if (rec.encoder !== undefined && rec.value !== undefined) {
      if (Array.isArray(rec.value)) {
        vals.push(...rec.value);
      } else {
        vals.push(rec.value);
      }
    }
  }
  walk(whereNode);
  return vals;
}

function hasSqlColumn(node: unknown, columnName: string): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some((item) => hasSqlColumn(item, columnName));
  }
  const rec = node as { name?: unknown; queryChunks?: unknown[] };
  if (rec.name === columnName) return true;
  if (Array.isArray(rec.queryChunks)) {
    return rec.queryChunks.some((c) => hasSqlColumn(c, columnName));
  }
  return false;
}

function createStockHarness(opts?: { companyAllowNegative?: boolean }) {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';
  const pcsUomId = '55555555-5555-4555-8555-555555555551';
  const boxUomId = '55555555-5555-4555-8555-555555555552';
  const whAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const whBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const itemAId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
  const itemBId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
  const itemNegId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const itemSvcId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc4';

  const state: HarnessState = {
    company: {
      id: companyId,
      allowNegativeStock: opts?.companyAllowNegative ?? false,
    },
    items: new Map([
      [
        itemAId,
        {
          id: itemAId,
          companyId,
          sku: 'ITEM-A',
          baseUomId: pcsUomId,
          itemType: 'STOCK',
          standardCost: '100.0000',
          allowNegativeStock: false,
        },
      ],
      [
        itemBId,
        {
          id: itemBId,
          companyId,
          sku: 'ITEM-B',
          baseUomId: pcsUomId,
          itemType: 'STOCK',
          standardCost: '50.0000',
          allowNegativeStock: false,
        },
      ],
      [
        itemNegId,
        {
          id: itemNegId,
          companyId,
          sku: 'ITEM-NEG',
          baseUomId: pcsUomId,
          itemType: 'STOCK',
          standardCost: '25.0000',
          allowNegativeStock: true,
        },
      ],
      [
        itemSvcId,
        {
          id: itemSvcId,
          companyId,
          sku: 'ITEM-SVC',
          baseUomId: pcsUomId,
          itemType: 'SERVICE',
          standardCost: '0.0000',
          allowNegativeStock: false,
        },
      ],
    ]),
    warehouses: new Map([
      [
        whAId,
        { id: whAId, companyId, branchId: branchRydId, code: 'WH-RYD' },
      ],
      [
        whBId,
        { id: whBId, companyId, branchId: branchJedId, code: 'WH-JED' },
      ],
    ]),
    conversions: [
      {
        companyId,
        fromUomId: boxUomId,
        toUomId: pcsUomId,
        conversionFactor: '12.000000',
        isActive: true,
      },
    ],
    balances: [],
    ledger: [],
    lockOrder: [],
    lockEvents: [],
    seqCounter: 0,
  };

  let balSeq = 0;
  let ledgerSeq = 0;

  function makeExecutor() {
    const exec = {
      execute: vi.fn(async (sqlQuery: unknown) => {
        const { text, params } = extractSqlTextAndParams(sqlQuery);
        if (text.includes('INSERT INTO stock_balances')) {
          const [cId, wId, iId] = params as [string, string, string];
          const exists = state.balances.find(
            (b) =>
              b.companyId === cId &&
              b.warehouseId === wId &&
              b.itemId === iId,
          );
          if (!exists) {
            balSeq += 1;
            state.balances.push({
              id: `bal-${balSeq}`,
              companyId: cId,
              warehouseId: wId,
              itemId: iId,
              qtyOnHand: '0.000000',
              avgUnitCost: '0.0000',
              totalValue: '0.0000',
              updatedAt: new Date(),
            });
          }
          return { rows: [] };
        }
        if (
          text.includes('FROM stock_ledger_entries') &&
          text.includes('FOR UPDATE')
        ) {
          const [cId, vType, vId] = params as [string, string, string];
          state.lockEvents.push('stock_ledger_entries');
          const matches = state.ledger.filter(
            (e) =>
              e.companyId === cId &&
              e.voucherType === vType &&
              e.voucherId === vId,
          );
          return {
            rows: matches.map((m) => ({ id: m.id })),
          };
        }
        if (text.includes('FOR UPDATE')) {
          const [cId, wId, iId] = params as [string, string, string];
          state.lockEvents.push('stock_balances');
          state.lockOrder.push({ warehouseId: wId, itemId: iId });
          const match = state.balances.find(
            (b) =>
              b.companyId === cId &&
              b.warehouseId === wId &&
              b.itemId === iId,
          );
          return {
            rows: match
              ? [
                  {
                    id: match.id,
                    qty_on_hand: match.qtyOnHand,
                    avg_unit_cost: match.avgUnitCost,
                    total_value: match.totalValue,
                  },
                ]
              : [],
          };
        }
        return { rows: [] };
      }),
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => ({
          where: vi.fn((whereNode: unknown) => {
            const vals = extractEqParams(whereNode);
            const runQuery = async () => {
              if (table === companies) {
                return [state.company];
              }
              if (table === uomConversions) {
                const [, fromId, toId] = vals as [string, string, string];
                return state.conversions.filter(
                  (c) => c.fromUomId === fromId && c.toUomId === toId,
                );
              }
              if (table === stockBalances) {
                return state.balances.filter((b) =>
                  vals.every(
                    (v) =>
                      b.companyId === v ||
                      b.warehouseId === v ||
                      b.itemId === v,
                  ),
                );
              }
              if (table === stockLedgerEntries) {
                if (hasSqlColumn(whereNode, 'reversal_of_entry_id')) {
                  const origIds = vals
                    .slice(1)
                    .filter((v): v is string => typeof v === 'string');
                  return state.ledger.filter(
                    (e) =>
                      e.reversalOfEntryId !== null &&
                      origIds.includes(e.reversalOfEntryId),
                  );
                }
                if (vals.length === 3) {
                  const [cId, vType, vId] = vals as [string, string, string];
                  return state.ledger.filter(
                    (e) =>
                      e.companyId === cId &&
                      e.voucherType === vType &&
                      e.voucherId === vId,
                  );
                }
                const origIds = vals.filter((v) => typeof v === 'string');
                return state.ledger.filter(
                  (e) =>
                    e.reversalOfEntryId !== null &&
                    origIds.includes(e.reversalOfEntryId),
                );
              }
              // items table fallback
              const targetItemId = vals[0] as string;
              const it = state.items.get(targetItemId);
              return it ? [it] : [];
            };
            return Object.assign(runQuery(), {
              limit: vi.fn(async () => runQuery()),
              orderBy: vi.fn(async () => runQuery()),
            });
          }),
        })),
      })),
      update: vi.fn(() => ({
        set: vi.fn((vals: Record<string, unknown>) => ({
          where: vi.fn(async (whereNode: unknown) => {
            const [id] = extractEqParams(whereNode) as [string];
            const target = state.balances.find((b) => b.id === id);
            if (target) {
              Object.assign(target, vals);
            }
            return [];
          }),
        })),
      })),
      insert: vi.fn(() => ({
        values: vi.fn((vals: Record<string, unknown>) => ({
          returning: vi.fn(async () => {
            ledgerSeq += 1;
            const row = {
              id: `sle-${ledgerSeq}`,
              createdAt: new Date(Date.now() + ledgerSeq),
              ...vals,
            } as typeof stockLedgerEntries.$inferSelect;
            state.ledger.push(row);
            return [row];
          }),
        })),
      })),
    };
    return exec;
  }

  const exec = makeExecutor();
  const mockDb = {
    ...exec,
    transaction: vi.fn(async (fn: (tx: ErpTransaction) => Promise<unknown>) =>
      fn(exec as unknown as ErpTransaction),
    ),
  } as unknown as ErpDatabase;

  const auditService = { log: vi.fn(async () => ({})) } as unknown as AuditService;
  const customFieldsService = {
    validateCustomData: vi.fn(async (_tx, _c, _e, d) => d),
  } as unknown as CustomFieldsService;
  const masterDataService = new MasterDataService(
    mockDb,
    auditService,
    customFieldsService,
  );
  const warehousesService = {
    getWarehouseOrThrow: vi.fn(async (_db, cId: string, wId: string) => {
      const w = state.warehouses.get(wId);
      if (!w || w.companyId !== cId) {
        throw new Error('Warehouse not found');
      }
      return w;
    }),
  } as unknown as WarehousesService;
  const orgService = {
    requireOpenFiscalPeriod: vi.fn(async () => ({
      id: 'fp-1',
      status: 'OPEN',
    })),
  } as unknown as OrgService;
  const sequenceService = {
    nextValue: vi.fn(async (_tx, input: { docType: string }) => {
      state.lockEvents.push('document_sequences');
      state.seqCounter += 1;
      const prefix =
        input.docType === 'STOCK_TRANSFER' || input.docType === 'STKT'
          ? 'STKT'
          : 'STKA';
      return {
        formattedNumber: `${prefix}-RYD-2026-${String(state.seqCounter).padStart(5, '0')}`,
        fiscalYear: 2026,
        seqNumber: state.seqCounter,
      };
    }),
  } as unknown as SequenceService;

  const stockLedgerService = new StockLedgerService(
    mockDb,
    masterDataService,
    warehousesService,
    orgService,
    sequenceService,
    auditService,
  );

  const adminCtx: RequestContextData = {
    userId,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-stock',
  };

  return {
    state,
    stockLedgerService,
    mockTx: exec as unknown as ErpTransaction,
    adminCtx,
    auditService,
    ids: {
      companyId,
      branchRydId,
      branchJedId,
      userId,
      pcsUomId,
      boxUomId,
      whAId,
      whBId,
      itemAId,
      itemBId,
      itemNegId,
      itemSvcId,
    },
  };
}

describe('StockLedgerService (F17)', () => {
  it('computes Moving Weighted Average (MWA) across receipts, issues at MWA, and zeros cleanly on stock depletion', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();

    // +10 @ 100 => qty=10, val=1000, avg=100
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'Receipt 1',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '100.0000' },
      ],
    });
    let bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('10.000000');
    expect(bal.avgUnitCost).toBe('100.0000');
    expect(bal.totalValue).toBe('1000.0000');

    // +10 @ 140 => qty=20, val=2400, avg=120
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'Receipt 2',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '140.0000' },
      ],
    });
    bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('20.000000');
    expect(bal.avgUnitCost).toBe('120.0000');
    expect(bal.totalValue).toBe('2400.0000');

    // -5 => OUT @ 120, qty=15, val=1800, avg=120
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Issue 5',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-5.000000' }],
    });
    bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('15.000000');
    expect(bal.avgUnitCost).toBe('120.0000');
    expect(bal.totalValue).toBe('1800.0000');

    // +5 @ 160 => qty=20, val=2600, avg=130
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Receipt 3',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '160.0000' },
      ],
    });
    bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('20.000000');
    expect(bal.avgUnitCost).toBe('130.0000');
    expect(bal.totalValue).toBe('2600.0000');

    // -20 => empties stock cleanly to 0.000000 / 0.0000 / 0.0000
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'Deplete',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-20.000000' }],
    });
    bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('0.000000');
    expect(bal.avgUnitCost).toBe('0.0000');
    expect(bal.totalValue).toBe('0.0000');
  });

  it('converts BOX -> PCS (x12) on stock adjustments and scales unitCost cleanly', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();

    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Box receipt',
      lines: [
        {
          itemId: ids.itemAId,
          uomId: ids.boxUomId,
          qtyDelta: '2.000000',
          unitCost: '1200.0000',
        },
      ],
    });

    const bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('24.000000');
    expect(bal.avgUnitCost).toBe('100.0000');
    expect(bal.totalValue).toBe('2400.0000');
  });

  it('enforces negative-stock protection (422) unless item or company allows negative stock', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();

    await expect(
      stockLedgerService.createAdjustment(adminCtx, {
        warehouseId: ids.whAId,
        postingDate: '2026-11-16',
        reason: 'Over-issue',
        lines: [{ itemId: ids.itemAId, qtyDelta: '-1.000000' }],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Item with allowNegativeStock: true succeeds
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Allowed negative',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '-2.000000' }],
    });
    const negBal = state.balances.find((b) => b.itemId === ids.itemNegId)!;
    expect(negBal.qtyOnHand).toBe('-2.000000');

    // Company-wide allowNegativeStock: true also allows negative stock
    const compHarness = createStockHarness({ companyAllowNegative: true });
    await compHarness.stockLedgerService.createAdjustment(
      compHarness.adminCtx,
      {
        warehouseId: compHarness.ids.whAId,
        postingDate: '2026-11-16',
        reason: 'Company override',
        lines: [{ itemId: compHarness.ids.itemAId, qtyDelta: '-3.000000' }],
      },
    );
    expect(compHarness.state.balances[0]!.qtyOnHand).toBe('-3.000000');
  });

  it('rejects SERVICE items on manual adjustments (422) but skips gracefully when skipServiceItems=true', async () => {
    const { stockLedgerService, mockTx, adminCtx, ids } = createStockHarness();

    await expect(
      stockLedgerService.createAdjustment(adminCtx, {
        warehouseId: ids.whAId,
        postingDate: '2026-11-16',
        reason: 'Service attempt',
        lines: [
          {
            itemId: ids.itemSvcId,
            qtyDelta: '1.000000',
            unitCost: '100.0000',
          },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const skipped = await stockLedgerService.recordMovement(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      warehouseId: ids.whAId,
      itemId: ids.itemSvcId,
      voucherType: 'SALES_INVOICE',
      voucherId: '00000000-0000-4000-8000-000000000001',
      voucherNumber: 'SINV-RYD-2026-00001',
      postingDate: '2026-11-16',
      qtyDelta: '-2.000000',
      skipServiceItems: true,
      createdByUserId: ids.userId,
    });
    expect(skipped).toBeNull();
  });

  it('acquires deterministic FOR UPDATE locks in sorted (warehouseId, itemId) order, preserves MWA on transfer, and enforces ScopeGuard', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();

    // Seed ITEM-A and ITEM-B in WH-A
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'Seed',
      lines: [
        { itemId: ids.itemBId, qtyDelta: '5.000000', unitCost: '50.0000' },
        { itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '110.0000' },
      ],
    });
    // First 2 locks from preLockBalances must be itemA then itemB (lexicographically ascending)
    expect(state.lockOrder.slice(0, 2)).toEqual([
      { warehouseId: ids.whAId, itemId: ids.itemAId },
      { warehouseId: ids.whAId, itemId: ids.itemBId },
    ]);

    state.lockOrder.length = 0;

    // Transfer WH-A -> WH-B for 4 ITEM-A
    await stockLedgerService.createTransfer(adminCtx, {
      fromWarehouseId: ids.whAId,
      toWarehouseId: ids.whBId,
      postingDate: '2026-11-16',
      notes: 'Inter-branch transfer',
      lines: [{ itemId: ids.itemAId, qty: '4.000000' }],
    });

    // Lock order starts with (whAId, itemAId) then (whBId, itemAId)
    expect(state.lockOrder.slice(0, 2)).toEqual([
      { warehouseId: ids.whAId, itemId: ids.itemAId },
      { warehouseId: ids.whBId, itemId: ids.itemAId },
    ]);

    const srcBal = state.balances.find(
      (b) => b.warehouseId === ids.whAId && b.itemId === ids.itemAId,
    )!;
    const dstBal = state.balances.find(
      (b) => b.warehouseId === ids.whBId && b.itemId === ids.itemAId,
    )!;
    expect(srcBal.qtyOnHand).toBe('6.000000');
    expect(srcBal.totalValue).toBe('660.0000');
    expect(dstBal.qtyOnHand).toBe('4.000000');
    expect(dstBal.avgUnitCost).toBe('110.0000');
    expect(dstBal.totalValue).toBe('440.0000');

    // BRANCH-scoped user for JED cannot adjust WH-RYD
    const jedCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      activeBranchId: ids.branchJedId,
      branchId: ids.branchJedId,
      allowedBranchIds: [ids.branchJedId],
    };
    await expect(
      stockLedgerService.createAdjustment(jedCtx, {
        warehouseId: ids.whAId,
        postingDate: '2026-11-16',
        reason: 'Unauthorized branch',
        lines: [
          { itemId: ids.itemAId, qtyDelta: '1.000000', unitCost: '10.0000' },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('reverses a stock voucher via append-only contra entries, restores exact balance, and rejects double-reversal (409)', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();

    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'To be reversed',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '8.000000', unitCost: '50.0000' },
      ],
    });

    const rev = await stockLedgerService.reverseVoucherEndpoint(
      adminCtx,
      adj.voucherType,
      adj.voucherId,
      { reason: 'Entered in error' },
    );
    expect(rev.entries).toHaveLength(1);
    expect(rev.entries[0]!.isReversal).toBe(true);
    expect(rev.entries[0]!.reversalOfEntryId).toBe(adj.entries[0]!.id);

    const bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('0.000000');
    expect(bal.totalValue).toBe('0.0000');

    await expect(
      stockLedgerService.reverseVoucherEndpoint(
        adminCtx,
        adj.voucherType,
        adj.voucherId,
        { reason: 'Duplicate reversal' },
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('acquires FOR UPDATE on stock_ledger_entries before sequence/balance locks and rejects post-preLockBalances concurrent double-reversal (409)', async () => {
    const { state, stockLedgerService, mockTx, adminCtx, ids } =
      createStockHarness();

    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Concurrency test',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '40.0000' },
      ],
    });

    state.lockEvents.length = 0;

    // Verify lock acquisition order on a normal reversal
    await stockLedgerService.reverseVoucherEndpoint(
      adminCtx,
      adj.voucherType,
      adj.voucherId,
      { reason: 'First reversal' },
    );
    // Verify lock acquisition order on a normal reversal (preLockBalances + recordMovement)
    expect(state.lockEvents.slice(0, 3)).toEqual([
      'stock_ledger_entries',
      'document_sequences',
      'stock_balances',
    ]);

    // Now test the post-preLockBalances re-check against a simulated concurrent reversal
    const adj2 = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'Race test',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '4.000000', unitCost: '40.0000' },
      ],
    });

    const txRecord = mockTx as unknown as {
      execute: (sqlQuery: unknown) => Promise<unknown>;
    };
    const origExecute = txRecord.execute;
    let injectedRace = false;
    txRecord.execute = vi.fn(async (sqlQuery: unknown) => {
      const res = await origExecute(sqlQuery);
      const { text } = extractSqlTextAndParams(sqlQuery);
      if (
        !injectedRace &&
        text.includes('FROM stock_balances') &&
        text.includes('FOR UPDATE')
      ) {
        injectedRace = true;
        state.ledger.push({
          ...adj2.entries[0]!,
          id: 'sle-raced-contra',
          voucherId: '00000000-0000-4000-8000-000000009999',
          voucherNumber: 'STKA-RYD-2026-99999',
          qtyDelta: '-4.000000',
          isReversal: true,
          reversalOfEntryId: adj2.entries[0]!.id,
          createdAt: new Date(),
        });
      }
      return res;
    });

    const ledgerCountBefore = state.ledger.length;
    await expect(
      stockLedgerService.reverseVoucherEndpoint(
        adminCtx,
        adj2.voucherType,
        adj2.voucherId,
        { reason: 'Competing reversal' },
      ),
    ).rejects.toThrow(ConflictException);

    // Only the 1 simulated racing reversal should exist — zero duplicate inserts
    expect(state.ledger.length).toBe(ledgerCountBefore + 1);
  });
});
