import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  accounts,
  companies,
  journalEntries,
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
import type { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';
import {
  MAX_STOCK_VOUCHER_LINES,
  stockAdjustmentSchema,
  stockTransferSchema,
} from '../modules/domains/inventory/inventory.dto';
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
  accounts: Array<{ id: string; code: string; subType: string | null }>;
  journalEntries: Array<Record<string, unknown>>;
  ensured: string[];
  sequenceDocTypes: string[];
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
    accounts: [
      { id: 'acc-1130', code: '1130', subType: 'INVENTORY' },
      { id: 'acc-5120', code: '5120', subType: 'INVENTORY_ADJ' },
      { id: 'acc-5110', code: '5110', subType: 'COGS' },
    ],
    journalEntries: [],
    ensured: [],
    sequenceDocTypes: [],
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
              if (table === accounts) {
                return state.accounts;
              }
              if (table === journalEntries) {
                return state.journalEntries.filter(
                  (e) =>
                    vals.includes(e.sourceDocId) && !e.reversalOfEntryId,
                );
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
    ensureSequenceForDate: vi.fn(
      async (_tx, input: { docType: string; date: string }) => {
        state.ensured.push(`${input.docType}:${input.date.slice(0, 4)}`);
      },
    ),
    nextValue: vi.fn(async (_tx, input: { docType: string }) => {
      state.lockEvents.push('document_sequences');
      state.sequenceDocTypes.push(input.docType);
      state.seqCounter += 1;
      const prefix = input.docType;
      return {
        formattedNumber: `${prefix}-RYD-2026-${String(state.seqCounter).padStart(5, '0')}`,
        fiscalYear: 2026,
        seqNumber: state.seqCounter,
      };
    }),
  } as unknown as SequenceService;

  let jeSeq = 0;
  const postingEngine = {
    postEntry: vi.fn(async (_tx, input: Record<string, unknown>) => {
      jeSeq += 1;
      const row = {
        id: `je-${jeSeq}`,
        entryNumber: `JE-RYD-2026-${String(jeSeq).padStart(5, '0')}`,
        status: 'POSTED',
        reversalOfEntryId: null,
        ...input,
      };
      state.journalEntries.push(row);
      return row;
    }),
    reverseEntry: vi.fn(async (_tx, input: { entryId: string }) => {
      jeSeq += 1;
      const orig = state.journalEntries.find((e) => e.id === input.entryId)!;
      orig.status = 'REVERSED';
      const contra = {
        id: `je-contra-${jeSeq}`,
        status: 'POSTED',
        reversalOfEntryId: input.entryId,
      };
      state.journalEntries.push(contra);
      return contra;
    }),
  } as unknown as PostingEngineService & {
    postEntry: ReturnType<typeof vi.fn>;
    reverseEntry: ReturnType<typeof vi.fn>;
  };

  const stockLedgerService = new StockLedgerService(
    mockDb,
    masterDataService,
    warehousesService,
    orgService,
    sequenceService,
    auditService,
    postingEngine,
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
    postingEngine,
    orgService,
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
    // global lock order: voucher rows -> balances -> STKR counter (journal counter last)
    expect(state.lockEvents.slice(0, 3)).toEqual([
      'stock_ledger_entries',
      'stock_balances',
      'document_sequences',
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

/** Invariant: per (warehouse, item) the append-only ledger sums to the balance row (qty and value). */
function assertLedgerMatchesBalances(state: HarnessState): void {
  for (const bal of state.balances) {
    const rows = state.ledger.filter(
      (e) => e.warehouseId === bal.warehouseId && e.itemId === bal.itemId,
    );
    const qty = rows.reduce((a, e) => a + Number(e.qtyDelta), 0);
    const val = rows.reduce(
      (a, e) =>
        a + (Number(e.qtyDelta) > 0 ? Number(e.totalCost) : -Number(e.totalCost)),
      0,
    );
    expect(qty).toBeCloseTo(Number(bal.qtyOnHand), 6);
    expect(val).toBeCloseTo(Number(bal.totalValue), 4);
  }
}

describe('StockLedgerService hardening (Tier 5 / R2 ledger core)', () => {
  it('B3: a positive stock adjustment posts Dr Inventory / Cr Inventory Adjustment for sum(totalCost) with STOCK_ADJUSTMENT provenance', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();

    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Found stock',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '100.0000' },
        { itemId: ids.itemBId, qtyDelta: '4.000000', unitCost: '50.0000' },
      ],
    });

    expect(postingEngine.postEntry).toHaveBeenCalledTimes(1);
    const input = postingEngine.postEntry.mock.calls[0]![1] as {
      sourceModule: string;
      sourceDocType: string;
      sourceDocId: string;
      sourceDocNumber: string;
      postingDate: string;
      branchId: string;
      lines: Array<{ accountId: string; debit: string; credit: string }>;
    };
    expect(input.sourceDocType).toBe('STOCK_ADJUSTMENT');
    expect(input.sourceModule).toBe('inventory');
    expect(input.sourceDocId).toBe(adj.voucherId);
    expect(input.sourceDocNumber).toBe(adj.voucherNumber);
    expect(input.postingDate).toBe('2026-11-16');
    expect(input.branchId).toBe(ids.branchRydId);
    // 10 x 100 + 4 x 50 = 1200 (same inventory account for both items => one Dr line)
    expect(input.lines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '1200.0000', credit: '0.0000' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '0.0000', credit: '1200.0000' }),
    ]);
    expect(adj.journalEntryId).toBe('je-1');
    expect(state.journalEntries).toHaveLength(1);
    assertLedgerMatchesBalances(state);
  });

  it('B3: a negative adjustment posts the reverse (Dr Adjustment / Cr Inventory) at the issued cost', async () => {
    const { stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'Seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '100.0000' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Shrinkage',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-3.000000' }],
    });
    const input = postingEngine.postEntry.mock.calls[1]![1] as {
      lines: Array<{ accountId: string; debit: string; credit: string }>;
    };
    expect(input.lines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '0.0000', credit: '300.0000' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '300.0000', credit: '0.0000' }),
    ]);
  });

  it('B3: transfers post no GL entry (value moves inside Inventory) and stock stays consistent', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'Seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '100.0000' }],
    });
    postingEngine.postEntry.mockClear();
    const transfer = await stockLedgerService.createTransfer(adminCtx, {
      fromWarehouseId: ids.whAId,
      toWarehouseId: ids.whBId,
      postingDate: '2026-11-16',
      lines: [{ itemId: ids.itemAId, qty: '4.000000' }],
    });
    expect(transfer.voucherType).toBe('STOCK_TRANSFER');
    expect(postingEngine.postEntry).not.toHaveBeenCalled();
    assertLedgerMatchesBalances(state);
  });

  it('B3: reversing an adjustment voucher also reverses its journal entry at the reversal date, in the same transaction', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Found stock',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '20.0000' }],
    });
    const rev = await stockLedgerService.reverseVoucherEndpoint(
      adminCtx,
      adj.voucherType,
      adj.voucherId,
      { reason: 'oops', postingDate: '2026-11-18' },
    );
    expect(postingEngine.reverseEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entryId: adj.journalEntryId,
        postingDate: '2026-11-18',
        reason: 'oops',
      }),
    );
    expect(rev.contraJournalEntryId).toMatch(/^je-contra-/);
    expect(state.journalEntries.find((e) => e.id === adj.journalEntryId)!.status).toBe(
      'REVERSED',
    );
    assertLedgerMatchesBalances(state);
  });

  it('B2a: the generic reverse endpoint only accepts STOCK_ADJUSTMENT / STOCK_TRANSFER (aliases STKA / STKT); document-owned vouchers get 409', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    const docVoucher = '00000000-0000-4000-8000-0000000000d1';
    // pretend a posted delivery note left a stock voucher behind
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'Seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    state.ledger.push({
      ...state.ledger[0]!,
      id: 'sle-dn',
      voucherType: 'DN',
      voucherId: docVoucher,
      voucherNumber: 'DN-RYD-2026-00001',
      qtyDelta: '-1.000000',
    });
    const before = state.ledger.length;

    for (const type of ['DN', 'SINV', 'GRN', 'BILL', 'SCN', 'BDN', 'JOB', 'dn', 'SALES_INVOICE']) {
      await expect(
        stockLedgerService.reverseVoucherEndpoint(adminCtx, type, docVoucher, {}),
      ).rejects.toThrow(/source document/);
    }
    expect(state.ledger).toHaveLength(before);

    // aliases resolve to the canonical voucher type
    const adj = state.ledger[0]!;
    const rev = await stockLedgerService.reverseVoucherEndpoint(
      adminCtx,
      'STKA',
      adj.voucherId,
      { reason: 'alias' },
    );
    expect(rev.voucherType).toBe('STOCK_ADJUSTMENT');
  });

  it('M1: reversal vouchers draw from the dedicated STKR series and never from the original document series', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'x',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    state.sequenceDocTypes.length = 0;
    state.ensured.length = 0;
    const rev = await stockLedgerService.reverseVoucherEndpoint(
      adminCtx,
      adj.voucherType,
      adj.voucherId,
      {},
    );
    expect(state.sequenceDocTypes).toEqual(['STKR']);
    expect(state.ensured).toEqual(['STKR:2026']);
    expect(rev.voucherNumber).toMatch(/^STKR-/);
    expect(rev.entries[0]!.voucherNumber).toBe(rev.voucherNumber);
  });

  it('M1: reverseVoucher called directly by sales/purchasing/vertical callers for any voucher type also uses STKR', async () => {
    const { state, stockLedgerService, mockTx, adminCtx, ids } =
      createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    const docVoucher = '00000000-0000-4000-8000-0000000000d2';
    await stockLedgerService.recordMovement(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      warehouseId: ids.whAId,
      itemId: ids.itemAId,
      voucherType: 'SINV',
      voucherId: docVoucher,
      voucherNumber: 'SINV-RYD-2026-00007',
      postingDate: '2026-11-16',
      qtyDelta: '-2.000000',
      createdByUserId: ids.userId,
    });
    state.sequenceDocTypes.length = 0;
    const rev = await stockLedgerService.reverseVoucher(mockTx, {
      companyId: ids.companyId,
      voucherType: 'SINV',
      voucherId: docVoucher,
      actorUserId: ids.userId,
    });
    expect(state.sequenceDocTypes).toEqual(['STKR']);
    expect(rev.voucherNumber).toMatch(/^STKR-/);
    // a document-owned voucher never triggers a stock-adjustment journal reversal
    expect(rev.contraJournalEntryId).toBeNull();
    assertLedgerMatchesBalances(state);
  });

  it('lock order: balances -> STKR counter -> the adjustment journal reversal LAST (journal counter is always the last lock)', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'x',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    const events: string[] = [];
    postingEngine.reverseEntry.mockImplementationOnce(async () => {
      events.push('reverseEntry');
      return { id: 'je-contra-x' };
    });
    state.lockEvents.length = 0;
    const origPush = state.lockEvents.push.bind(state.lockEvents);
    state.lockEvents.push = ((...items: string[]) => {
      events.push(...items);
      return origPush(...items);
    }) as typeof state.lockEvents.push;
    await stockLedgerService.reverseVoucherEndpoint(adminCtx, adj.voucherType, adj.voucherId, {});
    // (recordMovement re-takes the already-held balance lock, hence the second stock_balances)
    expect(events.slice(0, 3)).toEqual(['stock_ledger_entries', 'stock_balances', 'document_sequences']);
    expect(events.at(-1)).toBe('reverseEntry');
    expect(events.indexOf('document_sequences')).toBeLessThan(events.indexOf('reverseEntry'));
  });

  it('M7: adjustments and transfers provision the STKA / STKT counter for the posting year before consuming it', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2027-01-03',
      reason: 'new year',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    await stockLedgerService.createTransfer(adminCtx, {
      fromWarehouseId: ids.whAId,
      toWarehouseId: ids.whBId,
      postingDate: '2027-01-04',
      lines: [{ itemId: ids.itemAId, qty: '1.000000' }],
    });
    expect(state.ensured).toEqual(['STKA:2027', 'STKT:2027']);
  });

  it('M2: reversing a partially consumed receipt is rejected (409) and leaves balance and ledger untouched', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'GRN1',
      lines: [{ itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '1.0000' }],
    });
    const grn2 = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'GRN2',
      lines: [{ itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '100.0000' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'consume 9 at MWA 50.50',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-9.000000' }],
    });
    const bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal.qtyOnHand).toBe('11.000000');
    expect(bal.totalValue).toBe('555.5000');
    const snapshot = { ...bal };
    const ledgerBefore = state.ledger.length;

    // 11 left >= 10 received so qty stays positive, but the value (555.50 - 1000) would be negative
    await expect(
      stockLedgerService.reverseVoucherEndpoint(adminCtx, grn2.voucherType, grn2.voucherId, {}),
    ).rejects.toThrow(ConflictException);
    expect(state.balances.find((b) => b.itemId === ids.itemAId)).toMatchObject({
      qtyOnHand: snapshot.qtyOnHand,
      totalValue: snapshot.totalValue,
      avgUnitCost: snapshot.avgUnitCost,
    });
    expect(state.ledger).toHaveLength(ledgerBefore);
    assertLedgerMatchesBalances(state);
  });

  it('M2: reversing a receipt whose stock is gone is rejected (409) even for items that allow negative stock', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    const rcpt = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'receipt',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '10.000000', unitCost: '25.0000' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'consume 8',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '-8.000000' }],
    });
    await expect(
      stockLedgerService.reverseVoucherEndpoint(adminCtx, rcpt.voucherType, rcpt.voucherId, {}),
    ).rejects.toThrow(/partially consumed/);
    const bal = state.balances.find((b) => b.itemId === ids.itemNegId)!;
    expect(bal.qtyOnHand).toBe('2.000000');
    expect(bal.totalValue).toBe('50.0000');
    assertLedgerMatchesBalances(state);
  });

  it('M2: reversing an untouched receipt zeroes qty, avg and value exactly and keeps ledger == balance', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    const rcpt = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'receipt',
      lines: [{ itemId: ids.itemAId, qtyDelta: '7.000000', unitCost: '33.3333' }],
    });
    await stockLedgerService.reverseVoucherEndpoint(adminCtx, rcpt.voucherType, rcpt.voucherId, {});
    const bal = state.balances.find((b) => b.itemId === ids.itemAId)!;
    expect(bal).toMatchObject({ qtyOnHand: '0.000000', avgUnitCost: '0.0000', totalValue: '0.0000' });
    assertLedgerMatchesBalances(state);
  });

  it('M2: depletion takes out the exact remaining value (positive total_cost) so the ledger sum equals the balance', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '3.000000', unitCost: '33.3333' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'issue 1',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-1.000000' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'issue the rest',
      lines: [{ itemId: ids.itemAId, qtyDelta: '-2.000000' }],
    });
    const last = state.ledger[state.ledger.length - 1]!;
    expect(Number(last.totalCost)).toBeGreaterThan(0);
    expect(state.balances.find((b) => b.itemId === ids.itemAId)).toMatchObject({
      qtyOnHand: '0.000000',
      totalValue: '0.0000',
    });
    assertLedgerMatchesBalances(state);
  });

  it('M2/M4: a receipt that recovers from negative stock at the carrying cost leaves ledger == balance', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'seed 3 @ 10',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '3.000000', unitCost: '10.0000' }],
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'issue 5 (2 uncovered)',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '-5.000000' }],
    });
    expect(state.balances.find((b) => b.itemId === ids.itemNegId)).toMatchObject({
      qtyOnHand: '-2.000000',
      totalValue: '-20.0000',
    });
    // a cheaper receipt used to be rejected (422); it now recovers with a true-up (see the
    // "M4" tests below). A receipt at the carrying cost recovers cleanly too:
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'receipt 5 @ 10',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    assertLedgerMatchesBalances(state);
  });

  it('m3: a stock reversal dated before the original posting date is rejected (422) without consuming STKR', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    const adj = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'x',
      lines: [{ itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' }],
    });
    state.sequenceDocTypes.length = 0;
    await expect(
      stockLedgerService.reverseVoucherEndpoint(adminCtx, adj.voucherType, adj.voucherId, {
        postingDate: '2026-01-02',
      }),
    ).rejects.toThrow(/cannot precede the original posting date/);
    expect(state.sequenceDocTypes).toHaveLength(0);
    await expect(
      stockLedgerService.reverseVoucherEndpoint(adminCtx, adj.voucherType, adj.voucherId, {
        postingDate: '2026-11-16',
      }),
    ).resolves.toBeDefined();
  });

  it('DTO: adjustment and transfer line arrays are bounded', async () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const adjLines = Array.from({ length: MAX_STOCK_VOUCHER_LINES + 1 }, (_, i) => ({
      itemId: uuid(i + 1),
      qtyDelta: '1',
    }));
    expect(
      stockAdjustmentSchema.safeParse({
        warehouseId: uuid(9000),
        postingDate: '2026-11-16',
        reason: 'bulk',
        lines: adjLines,
      }).success,
    ).toBe(false);
    expect(
      stockTransferSchema.safeParse({
        fromWarehouseId: uuid(9000),
        toWarehouseId: uuid(9001),
        postingDate: '2026-11-16',
        lines: adjLines.map((l) => ({ itemId: l.itemId, qty: '1' })),
      }).success,
    ).toBe(false);
    expect(
      stockAdjustmentSchema.safeParse({
        warehouseId: uuid(9000),
        postingDate: '2026-11-16',
        reason: 'ok',
        lines: adjLines.slice(0, 5),
      }).success,
    ).toBe(true);
  });
});

/** GL balance (debit - credit) of one account across every journal posted through the harness. */
function glBalance(state: HarnessState, accountId: string): number {
  let net = 0;
  for (const je of state.journalEntries) {
    const lines = (je.lines ?? []) as Array<{
      accountId: string;
      debit: string;
      credit: string;
    }>;
    for (const l of lines) {
      if (l.accountId === accountId) {
        net += Number(l.debit) - Number(l.credit);
      }
    }
  }
  return net;
}

function totalStockValue(state: HarnessState): number {
  return state.balances.reduce((a, b) => a + Number(b.totalValue), 0);
}

describe('StockLedgerService global lock order (R2 M3)', () => {
  it('createAdjustment locks balances BEFORE the STKA counter, and the journal counter (postEntry) comes last', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    const events: string[] = [];
    const origPush = state.lockEvents.push.bind(state.lockEvents);
    state.lockEvents.push = ((...items: string[]) => {
      events.push(...items);
      return origPush(...items);
    }) as typeof state.lockEvents.push;
    postingEngine.postEntry.mockImplementationOnce(async (_tx, input) => {
      events.push('journal_counter');
      return { id: 'je-x', entryNumber: 'JE-X', ...(input as object) };
    });
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-16',
      reason: 'order',
      lines: [
        { itemId: ids.itemAId, qtyDelta: '5.000000', unitCost: '10.0000' },
        { itemId: ids.itemBId, qtyDelta: '5.000000', unitCost: '10.0000' },
      ],
    });
    // both balances are locked before the STKA counter; the journal counter is the last lock
    expect(events.slice(0, 3)).toEqual([
      'stock_balances',
      'stock_balances',
      'document_sequences',
    ]);
    expect(events.at(-1)).toBe('journal_counter');
    expect(events.indexOf('document_sequences')).toBeLessThan(
      events.indexOf('journal_counter'),
    );
  });

  it('createTransfer locks both warehouses balances BEFORE the STKT counter', async () => {
    const { state, stockLedgerService, adminCtx, ids } = createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'seed',
      lines: [{ itemId: ids.itemAId, qtyDelta: '10.000000', unitCost: '10.0000' }],
    });
    state.lockEvents.length = 0;
    await stockLedgerService.createTransfer(adminCtx, {
      fromWarehouseId: ids.whAId,
      toWarehouseId: ids.whBId,
      postingDate: '2026-11-16',
      lines: [{ itemId: ids.itemAId, qty: '4.000000' }],
    });
    expect(state.lockEvents.slice(0, 3)).toEqual([
      'stock_balances',
      'stock_balances',
      'document_sequences',
    ]);
  });

  it('reverseVoucher pre-locks the voucher balances before the STKR counter for document-owned vouchers too (caller reverses its journal afterwards)', async () => {
    const { state, stockLedgerService, mockTx, ids } = createStockHarness();
    const docVoucher = '00000000-0000-4000-8000-0000000000e1';
    await stockLedgerService.recordMovement(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      warehouseId: ids.whAId,
      itemId: ids.itemAId,
      voucherType: 'GRN',
      voucherId: docVoucher,
      voucherNumber: 'GRN-1',
      postingDate: '2026-11-16',
      qtyDelta: '3.000000',
      unitCost: '10.0000',
      exactTotalCost: '30.0000',
      createdByUserId: ids.userId,
    });
    state.lockEvents.length = 0;
    await stockLedgerService.reverseVoucher(mockTx, {
      companyId: ids.companyId,
      voucherType: 'GRN',
      voucherId: docVoucher,
      actorUserId: ids.userId,
    });
    expect(state.lockEvents.slice(0, 3)).toEqual([
      'stock_ledger_entries',
      'stock_balances',
      'document_sequences',
    ]);
  });
});

describe('StockLedgerService negative-stock recovery true-up (R2 M4)', () => {
  /** itemNeg in whA: +3 @ 10, then issue 5 => -2 qty / -20.00 value (2 units uncovered at 10). */
  async function negativePosition() {
    const h = createStockHarness();
    await h.stockLedgerService.createAdjustment(h.adminCtx, {
      warehouseId: h.ids.whAId,
      postingDate: '2026-11-15',
      reason: 'seed 3 @ 10',
      lines: [{ itemId: h.ids.itemNegId, qtyDelta: '3.000000', unitCost: '10.0000' }],
    });
    await h.stockLedgerService.createAdjustment(h.adminCtx, {
      warehouseId: h.ids.whAId,
      postingDate: '2026-11-16',
      reason: 'issue 5 (2 uncovered)',
      lines: [{ itemId: h.ids.itemNegId, qtyDelta: '-5.000000' }],
    });
    expect(
      h.state.balances.find((b) => b.itemId === h.ids.itemNegId),
    ).toMatchObject({ qtyOnHand: '-2.000000', totalValue: '-20.0000' });
    return h;
  }

  it('s11 shape: a cheaper receipt 5 @ 2 recovers to qty 3 / value 6.00 (3 x 2), true-up folded into the entry and posted Cr COGS', async () => {
    const { state, stockLedgerService, adminCtx, ids } = await negativePosition();
    const res = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'cheap receipt 5 @ 2',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '5.000000', unitCost: '2.0000' }],
    });
    expect(
      state.balances.find((b) => b.itemId === ids.itemNegId),
    ).toMatchObject({
      qtyOnHand: '3.000000',
      totalValue: '6.0000',
      avgUnitCost: '2.0000',
    });
    // entry: own cost 10.00 + 16.00 true-up (the 2 uncovered units were costed 20.00, true cost 4.00)
    expect(res.entries[0]).toMatchObject({
      qtyDelta: '5.000000',
      unitCost: '2.0000',
      totalCost: '26.0000',
      revaluationAmount: '16.0000',
    });
    assertLedgerMatchesBalances(state);
    // GL: Dr Inventory 26 / Cr Inventory Adjustment 10 / Cr COGS 16
    const lines = (state.journalEntries.at(-1)!.lines as Array<{
      accountId: string;
      debit: string;
      credit: string;
    }>);
    expect(lines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '26.0000', credit: '0.0000' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '0.0000', credit: '10.0000' }),
      expect.objectContaining({ accountId: 'acc-5110', debit: '0.0000', credit: '16.0000' }),
    ]);
    // GL inventory == stock value
    expect(glBalance(state, 'acc-1130')).toBeCloseTo(totalStockValue(state), 4);
  });

  it('a receipt that brings the position exactly to zero clears the value to 0.00 (avg 0)', async () => {
    const { state, stockLedgerService, adminCtx, ids } = await negativePosition();
    const res = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'receipt 2 @ 4',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '2.000000', unitCost: '4.0000' }],
    });
    expect(
      state.balances.find((b) => b.itemId === ids.itemNegId),
    ).toMatchObject({ qtyOnHand: '0.000000', totalValue: '0.0000', avgUnitCost: '0.0000' });
    expect(res.entries[0]).toMatchObject({ totalCost: '20.0000', revaluationAmount: '12.0000' });
    assertLedgerMatchesBalances(state);
    expect(glBalance(state, 'acc-1130')).toBeCloseTo(totalStockValue(state), 4);
  });

  it('a dearer receipt re-prices the other way: Dr COGS / Cr Inventory for the under-costed shortfall', async () => {
    const { state, stockLedgerService, adminCtx, ids } = await negativePosition();
    const res = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'dear receipt 5 @ 12',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '5.000000', unitCost: '12.0000' }],
    });
    // 3 units on hand valued at the incoming 12 = 36.00; carried -20 + own cost 60 = 40 -> true-up -4
    expect(
      state.balances.find((b) => b.itemId === ids.itemNegId),
    ).toMatchObject({ qtyOnHand: '3.000000', totalValue: '36.0000', avgUnitCost: '12.0000' });
    expect(res.entries[0]).toMatchObject({ totalCost: '56.0000', revaluationAmount: '-4.0000' });
    const lines = state.journalEntries.at(-1)!.lines as Array<{
      accountId: string;
      debit: string;
      credit: string;
    }>;
    expect(lines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '56.0000', credit: '0.0000' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '0.0000', credit: '60.0000' }),
      expect.objectContaining({ accountId: 'acc-5110', debit: '4.0000', credit: '0.0000' }),
    ]);
    assertLedgerMatchesBalances(state);
    expect(glBalance(state, 'acc-1130')).toBeCloseTo(totalStockValue(state), 4);
  });

  it('an inflow that leaves the position still negative is a plain addition (no true-up)', async () => {
    const { state, stockLedgerService, adminCtx, ids } = await negativePosition();
    const res = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'receipt 1 @ 2',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '1.000000', unitCost: '2.0000' }],
    });
    expect(res.entries[0]).toMatchObject({ totalCost: '2.0000', revaluationAmount: '0.0000' });
    expect(
      state.balances.find((b) => b.itemId === ids.itemNegId),
    ).toMatchObject({ qtyOnHand: '-1.000000', totalValue: '-18.0000' });
    assertLedgerMatchesBalances(state);
  });

  it('reversing the consumed recovery receipt keeps the 409 (partially consumed), a different case from the true-up', async () => {
    const { state, stockLedgerService, adminCtx, ids } = await negativePosition();
    const rec = await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-17',
      reason: 'cheap receipt 5 @ 2',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '5.000000', unitCost: '2.0000' }],
    });
    await expect(
      stockLedgerService.reverseVoucherEndpoint(adminCtx, rec.voucherType, rec.voucherId, {}),
    ).rejects.toThrow(/partially consumed/);
    assertLedgerMatchesBalances(state);
  });

  it('a transfer into a negative location re-prices the destination and posts the true-up journal (Dr COGS / Cr Inventory), reversible with its journal', async () => {
    const { state, stockLedgerService, postingEngine, adminCtx, ids } =
      createStockHarness();
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whAId,
      postingDate: '2026-11-15',
      reason: 'seed A 10 @ 10',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '10.000000', unitCost: '10.0000' }],
    });
    // whB oversold by 2 at zero carrying cost (never received anything)
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whBId,
      postingDate: '2026-11-15',
      reason: 'issue 2 from empty B',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '-2.000000' }],
    });
    postingEngine.postEntry.mockClear();
    const tr = await stockLedgerService.createTransfer(adminCtx, {
      fromWarehouseId: ids.whAId,
      toWarehouseId: ids.whBId,
      postingDate: '2026-11-16',
      lines: [{ itemId: ids.itemNegId, qty: '5.000000' }],
    });
    const destBal = state.balances.find(
      (b) => b.warehouseId === ids.whBId && b.itemId === ids.itemNegId,
    )!;
    expect(destBal).toMatchObject({ qtyOnHand: '3.000000', totalValue: '30.0000' });
    expect(postingEngine.postEntry).toHaveBeenCalledTimes(1);
    const input = postingEngine.postEntry.mock.calls[0]![1] as {
      sourceDocType: string;
      lines: Array<{ accountId: string; debit: string; credit: string }>;
    };
    expect(input.sourceDocType).toBe('STOCK_TRANSFER');
    expect(input.lines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '0.0000', credit: '20.0000' }),
      expect.objectContaining({ accountId: 'acc-5110', debit: '20.0000', credit: '0.0000' }),
    ]);
    expect(tr.journalEntryId).toBeTruthy();
    assertLedgerMatchesBalances(state);

    // the transfer journal is reversed together with its stock when the voucher is reversed
    // (possible once the destination holds enough stock again)
    await stockLedgerService.createAdjustment(adminCtx, {
      warehouseId: ids.whBId,
      postingDate: '2026-11-17',
      reason: 'restock B 10 @ 3',
      lines: [{ itemId: ids.itemNegId, qtyDelta: '10.000000', unitCost: '3.0000' }],
    });
    postingEngine.reverseEntry.mockClear();
    await stockLedgerService.reverseVoucherEndpoint(adminCtx, 'STOCK_TRANSFER', tr.voucherId, {});
    expect(postingEngine.reverseEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ entryId: tr.journalEntryId }),
    );
    assertLedgerMatchesBalances(state);
  });
});

describe('StockLedgerService reversal rounding residue (R2 m9)', () => {
  async function receiptWithDrift(drift: string) {
    const h = createStockHarness();
    const voucherId = '00000000-0000-4000-8000-0000000000f1';
    await h.stockLedgerService.recordMovement(h.mockTx, {
      companyId: h.ids.companyId,
      branchId: h.ids.branchRydId,
      warehouseId: h.ids.whAId,
      itemId: h.ids.itemAId,
      voucherType: 'GRN',
      voucherId,
      voucherNumber: 'GRN-1',
      postingDate: '2026-11-16',
      qtyDelta: '10.000000',
      unitCost: '10.0000',
      exactTotalCost: '100.0000',
      createdByUserId: h.ids.userId,
    });
    // moving-average rounding residue accumulated on the balance
    const bal = h.state.balances.find((b) => b.itemId === h.ids.itemAId)!;
    bal.totalValue = drift;
    return { ...h, voucherId };
  }

  it('absorbs a residue of 0.0040 into the reversal entry (qty zero, value zero) and reports the GL correction lines', async () => {
    const { state, stockLedgerService, mockTx, ids, voucherId } =
      await receiptWithDrift('100.0040');
    const rev = await stockLedgerService.reverseVoucher(mockTx, {
      companyId: ids.companyId,
      voucherType: 'GRN',
      voucherId,
      actorUserId: ids.userId,
    });
    expect(
      state.balances.find((b) => b.itemId === ids.itemAId),
    ).toMatchObject({ qtyOnHand: '0.000000', totalValue: '0.0000', avgUnitCost: '0.0000' });
    expect(rev.entries[0]).toMatchObject({
      qtyDelta: '-10.000000',
      totalCost: '100.0040',
      revaluationAmount: '-0.0040',
      isReversal: true,
    });
    // value leaves Inventory: Cr Inventory 0.0040 / Dr Inventory Adjustment 0.0040 on the contra
    expect(rev.journalAdjustmentLines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '0.0000', credit: '0.0040' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '0.0040', credit: '0.0000' }),
    ]);
  });

  it('absorbs a negative residue the other way', async () => {
    const { state, stockLedgerService, mockTx, ids, voucherId } =
      await receiptWithDrift('99.9960');
    const rev = await stockLedgerService.reverseVoucher(mockTx, {
      companyId: ids.companyId,
      voucherType: 'GRN',
      voucherId,
      actorUserId: ids.userId,
    });
    expect(
      state.balances.find((b) => b.itemId === ids.itemAId),
    ).toMatchObject({ qtyOnHand: '0.000000', totalValue: '0.0000' });
    expect(rev.entries[0]).toMatchObject({ totalCost: '99.9960', revaluationAmount: '0.0040' });
    expect(rev.journalAdjustmentLines).toEqual([
      expect.objectContaining({ accountId: 'acc-1130', debit: '0.0040', credit: '0.0000' }),
      expect.objectContaining({ accountId: 'acc-5120', debit: '0.0000', credit: '0.0040' }),
    ]);
  });

  it('still rejects (409) a leftover value above the tolerance and leaves no reversal behind', async () => {
    const { state, stockLedgerService, mockTx, ids, voucherId } =
      await receiptWithDrift('100.0500');
    const before = state.ledger.length;
    await expect(
      stockLedgerService.reverseVoucher(mockTx, {
        companyId: ids.companyId,
        voucherType: 'GRN',
        voucherId,
        actorUserId: ids.userId,
      }),
    ).rejects.toThrow(ConflictException);
    expect(state.ledger).toHaveLength(before);
  });

  it('an exact reversal reports no correction lines', async () => {
    const { stockLedgerService, mockTx, ids, voucherId } = await receiptWithDrift('100.0000');
    const rev = await stockLedgerService.reverseVoucher(mockTx, {
      companyId: ids.companyId,
      voucherType: 'GRN',
      voucherId,
      actorUserId: ids.userId,
    });
    expect(rev.journalAdjustmentLines).toEqual([]);
    expect(rev.entries[0]).toMatchObject({ revaluationAmount: '0.0000' });
  });
});
