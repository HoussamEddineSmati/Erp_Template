import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  companies,
  desc,
  eq,
  gte,
  inArray,
  lte,
  sql,
  stockBalances,
  stockLedgerEntries,
  warehouses,
} from '@erp/database';
import {
  type DecimalValue,
  type StockAdjustmentDto,
  type StockTransferDto,
  calculateMovingWeightedAverage,
  roundMoney,
  roundQty,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  type ErpTransaction,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { AuditService } from '../../core/audit/audit.service';
import { OrgService } from '../../core/org/org.service';
import { SequenceService } from '../../core/sequences/sequences.service';
import { MasterDataService } from '../master-data/master-data.service';
import type {
  ListBalancesQueryDto,
  ListLedgerQueryDto,
  ReverseStockVoucherDto,
} from './inventory.dto';
import { WarehousesService } from './warehouses.service';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

export interface RecordStockMovementInput {
  companyId: string;
  branchId: string;
  warehouseId: string;
  itemId: string;
  uomId?: string;
  voucherType: string;
  voucherId: string;
  voucherNumber: string;
  postingDate: string;
  qtyDelta: DecimalValue;
  unitCost?: DecimalValue;
  overrideUnitCost?: DecimalValue;
  exactTotalCost?: DecimalValue;
  isReversal?: boolean;
  reversalOfEntryId?: string | null;
  skipServiceItems?: boolean;
  createdByUserId: string;
}

export interface ReverseStockVoucherInput {
  companyId: string;
  voucherType: string;
  voucherId: string;
  actorUserId: string;
  postingDate?: string;
  reason?: string;
  correlationId?: string | null;
  ipAddress?: string | null;
}

interface LockedBalanceRow {
  id: string;
  qty_on_hand: string;
  avg_unit_cost: string;
  total_value: string;
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[];
  }
  if (result && typeof result === 'object' && 'rows' in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as T[];
    }
  }
  return [];
}

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

function sortBalanceKeys(
  pairs: ReadonlyArray<{ warehouseId: string; itemId: string }>,
): Array<{ warehouseId: string; itemId: string }> {
  const seen = new Set<string>();
  const unique: Array<{ warehouseId: string; itemId: string }> = [];
  for (const pair of pairs) {
    const key = `${pair.warehouseId}::${pair.itemId}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(pair);
    }
  }
  return unique.sort(
    (a, b) =>
      a.warehouseId.localeCompare(b.warehouseId) ||
      a.itemId.localeCompare(b.itemId),
  );
}

@Injectable()
export class StockLedgerService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly masterDataService: MasterDataService,
    private readonly warehousesService: WarehousesService,
    private readonly orgService: OrgService,
    private readonly sequenceService: SequenceService,
    private readonly auditService: AuditService,
  ) {}

  private async ensureAndLockBalance(
    tx: ErpTransaction,
    companyId: string,
    warehouseId: string,
    itemId: string,
  ): Promise<LockedBalanceRow> {
    await tx.execute(
      sql`INSERT INTO stock_balances (company_id, warehouse_id, item_id, qty_on_hand, avg_unit_cost, total_value)
          VALUES (${companyId}, ${warehouseId}, ${itemId}, '0.000000', '0.0000', '0.0000')
          ON CONFLICT (company_id, warehouse_id, item_id) DO NOTHING`,
    );

    const lockRes = await tx.execute(
      sql`SELECT id, qty_on_hand, avg_unit_cost, total_value
          FROM stock_balances
          WHERE company_id = ${companyId}
            AND warehouse_id = ${warehouseId}
            AND item_id = ${itemId}
          FOR UPDATE`,
    );

    const locked = extractRows<LockedBalanceRow>(lockRes)[0];
    if (!locked) {
      throw new Error(
        `Failed to acquire FOR UPDATE lock on stock_balances (${warehouseId}, ${itemId})`,
      );
    }
    return locked;
  }

  async preLockBalances(
    tx: ErpTransaction,
    companyId: string,
    pairs: ReadonlyArray<{ warehouseId: string; itemId: string }>,
  ): Promise<void> {
    const sorted = sortBalanceKeys(pairs);
    for (const pair of sorted) {
      await this.ensureAndLockBalance(
        tx,
        companyId,
        pair.warehouseId,
        pair.itemId,
      );
    }
  }

  async getBalance(
    txOrDb: DbExecutor,
    companyId: string,
    warehouseId: string,
    itemId: string,
  ) {
    const [bal] = await txOrDb
      .select()
      .from(stockBalances)
      .where(
        and(
          eq(stockBalances.companyId, companyId),
          eq(stockBalances.warehouseId, warehouseId),
          eq(stockBalances.itemId, itemId),
        ),
      )
      .limit(1);
    return (
      bal ?? {
        companyId,
        warehouseId,
        itemId,
        qtyOnHand: '0.000000',
        avgUnitCost: '0.0000',
        totalValue: '0.0000',
      }
    );
  }

  async recordMovement(
    tx: ErpTransaction,
    input: RecordStockMovementInput,
  ): Promise<typeof stockLedgerEntries.$inferSelect | null> {
    const item = await this.masterDataService.getItemOrThrow(
      tx,
      input.companyId,
      input.itemId,
    );

    if (item.itemType === 'SERVICE') {
      if (input.skipServiceItems) {
        return null;
      }
      throw new UnprocessableEntityException(
        `Stock movement is not allowed for SERVICE item '${item.sku}'`,
      );
    }

    const dRawDelta = toDecimal(input.qtyDelta);
    if (dRawDelta.isZero()) {
      throw new UnprocessableEntityException(
        'Stock movement qtyDelta cannot be zero',
      );
    }

    if (input.unitCost !== undefined && toDecimal(input.unitCost).lt(0)) {
      throw new UnprocessableEntityException(
        'Stock movement unitCost cannot be negative',
      );
    }

    const converted = await this.masterDataService.convertToBaseQty(tx, {
      companyId: input.companyId,
      itemId: input.itemId,
      uomId: input.uomId,
      qty: input.qtyDelta,
      unitCost: input.unitCost,
    });

    const dBaseDelta = toDecimal(converted.baseQty);
    const locked = await this.ensureAndLockBalance(
      tx,
      input.companyId,
      input.warehouseId,
      input.itemId,
    );

    const [company] = await tx
      .select({ allowNegativeStock: companies.allowNegativeStock })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .limit(1);

    if (!company) {
      throw new NotFoundException(`Company '${input.companyId}' not found`);
    }

    const dCurrentQty = toDecimal(locked.qty_on_hand);
    const dCurrentAvg = toDecimal(locked.avg_unit_cost);
    const dCurrentVal = toDecimal(locked.total_value);
    const dNewQty = dCurrentQty.plus(dBaseDelta);

    if (
      dNewQty.lt(0) &&
      !item.allowNegativeStock &&
      !company.allowNegativeStock
    ) {
      throw new UnprocessableEntityException(
        `Insufficient stock for item '${item.sku}' in warehouse '${input.warehouseId}': onHand=${roundQty(dCurrentQty)}, requested=${roundQty(dBaseDelta)}`,
      );
    }

    let entryUnitCost: string;
    let entryTotalCost: string;
    let newQtyStr: string;
    let newAvgUnitCostStr: string;
    let newTotalValueStr: string;

    if (dBaseDelta.gt(0)) {
      const resolvedIncomingUnitCost =
        converted.baseUnitCost !== undefined
          ? converted.baseUnitCost
          : dCurrentQty.gt(0) && dCurrentAvg.gt(0)
            ? roundMoney(dCurrentAvg)
            : roundMoney(item.standardCost);

      const dInUnitCost = toDecimal(resolvedIncomingUnitCost);
      entryUnitCost = roundMoney(dInUnitCost);

      if (input.exactTotalCost !== undefined) {
        entryTotalCost = roundMoney(input.exactTotalCost);
        const dNewVal = dCurrentVal.plus(toDecimal(entryTotalCost));
        newQtyStr = roundQty(dNewQty);
        newTotalValueStr = roundMoney(dNewVal);
        newAvgUnitCostStr =
          dNewQty.gt(0) && dNewVal.gte(0)
            ? roundMoney(dNewVal.div(dNewQty))
            : entryUnitCost;
      } else if (dCurrentQty.gte(0) && dCurrentVal.gte(0)) {
        const mwa = calculateMovingWeightedAverage({
          currentQty: dCurrentQty,
          currentTotalValue: dCurrentVal,
          incomingQty: dBaseDelta,
          incomingUnitCost: dInUnitCost,
        });
        entryTotalCost = roundMoney(dBaseDelta.mul(dInUnitCost));
        newQtyStr = mwa.newQty;
        newTotalValueStr = mwa.newTotalValue;
        newAvgUnitCostStr = mwa.newAvgUnitCost;
      } else {
        entryTotalCost = roundMoney(dBaseDelta.mul(dInUnitCost));
        const dNewVal = dCurrentVal.plus(toDecimal(entryTotalCost));
        newQtyStr = roundQty(dNewQty);
        newTotalValueStr = roundMoney(dNewVal);
        newAvgUnitCostStr =
          dNewQty.gt(0) && dNewVal.gte(0)
            ? roundMoney(dNewVal.div(dNewQty))
            : entryUnitCost;
      }
    } else {
      const dOutQty = dBaseDelta.abs();
      const dCostPerUnit =
        input.overrideUnitCost !== undefined
          ? toDecimal(input.overrideUnitCost)
          : dCurrentAvg;

      entryUnitCost = roundMoney(dCostPerUnit);

      if (dNewQty.isZero()) {
        entryTotalCost = roundMoney(dCurrentVal.abs());
        newQtyStr = '0.000000';
        newTotalValueStr = '0.0000';
        newAvgUnitCostStr = '0.0000';
      } else {
        entryTotalCost =
          input.exactTotalCost !== undefined
            ? roundMoney(input.exactTotalCost)
            : roundMoney(dOutQty.mul(dCostPerUnit));
        const dNewVal = dCurrentVal.minus(toDecimal(entryTotalCost));
        newQtyStr = roundQty(dNewQty);
        newTotalValueStr = roundMoney(dNewVal);
        newAvgUnitCostStr =
          dNewQty.gt(0) && dNewVal.gte(0)
            ? input.overrideUnitCost !== undefined
              ? roundMoney(dNewVal.div(dNewQty))
              : roundMoney(dCurrentAvg)
            : entryUnitCost;
      }
    }

    await tx
      .update(stockBalances)
      .set({
        qtyOnHand: newQtyStr,
        avgUnitCost: newAvgUnitCostStr,
        totalValue: newTotalValueStr,
        updatedAt: new Date(),
      })
      .where(eq(stockBalances.id, locked.id));

    const [entry] = await tx
      .insert(stockLedgerEntries)
      .values({
        companyId: input.companyId,
        branchId: input.branchId,
        warehouseId: input.warehouseId,
        itemId: input.itemId,
        voucherType: input.voucherType,
        voucherId: input.voucherId,
        voucherNumber: input.voucherNumber,
        postingDate: input.postingDate,
        qtyDelta: roundQty(dBaseDelta),
        unitCost: entryUnitCost,
        totalCost: entryTotalCost,
        balanceQty: newQtyStr,
        balanceValue: newTotalValueStr,
        isReversal: input.isReversal ?? false,
        reversalOfEntryId: input.reversalOfEntryId ?? null,
        createdByUserId: input.createdByUserId,
      })
      .returning();

    if (!entry) {
      throw new Error('Failed to insert stock ledger entry');
    }

    return entry;
  }

  async reverseVoucher(tx: ErpTransaction, params: ReverseStockVoucherInput) {
    await tx.execute(
      sql`SELECT id
          FROM stock_ledger_entries
          WHERE company_id = ${params.companyId}
            AND voucher_type = ${params.voucherType}
            AND voucher_id = ${params.voucherId}
          ORDER BY created_at ASC, id ASC
          FOR UPDATE`,
    );

    const originalEntries = await tx
      .select()
      .from(stockLedgerEntries)
      .where(
        and(
          eq(stockLedgerEntries.companyId, params.companyId),
          eq(stockLedgerEntries.voucherType, params.voucherType),
          eq(stockLedgerEntries.voucherId, params.voucherId),
        ),
      )
      .orderBy(asc(stockLedgerEntries.createdAt), asc(stockLedgerEntries.id));

    if (originalEntries.length === 0) {
      throw new NotFoundException(
        `No stock ledger entries found for ${params.voucherType}/${params.voucherId}`,
      );
    }

    if (originalEntries.some((e) => e.isReversal)) {
      throw new ConflictException(
        'Cannot reverse a stock reversal voucher',
      );
    }

    const originalIds = originalEntries.map((e) => e.id);
    const existingReversals = await tx
      .select({ id: stockLedgerEntries.id })
      .from(stockLedgerEntries)
      .where(
        and(
          eq(stockLedgerEntries.companyId, params.companyId),
          inArray(stockLedgerEntries.reversalOfEntryId, originalIds),
        ),
      )
      .limit(1);

    if (existingReversals.length > 0) {
      throw new ConflictException(
        `Stock voucher ${params.voucherType}/${params.voucherId} has already been reversed`,
      );
    }

    const reversalDate = params.postingDate ?? originalEntries[0]!.postingDate;
    await this.orgService.requireOpenFiscalPeriod(
      tx,
      params.companyId,
      reversalDate,
    );

    const reversalVoucherId = randomUUID();
    const { formattedNumber } = await this.sequenceService.nextValue(tx, {
      companyId: params.companyId,
      branchId: originalEntries[0]!.branchId,
      docType: params.voucherType,
      date: reversalDate,
    });

    await this.preLockBalances(
      tx,
      params.companyId,
      originalEntries.map((e) => ({
        warehouseId: e.warehouseId,
        itemId: e.itemId,
      })),
    );

    const recheckReversals = await tx
      .select({ id: stockLedgerEntries.id })
      .from(stockLedgerEntries)
      .where(
        and(
          eq(stockLedgerEntries.companyId, params.companyId),
          inArray(stockLedgerEntries.reversalOfEntryId, originalIds),
        ),
      )
      .limit(1);

    if (recheckReversals.length > 0) {
      throw new ConflictException(
        `Stock voucher ${params.voucherType}/${params.voucherId} has already been reversed`,
      );
    }

    const reversalEntries: Array<typeof stockLedgerEntries.$inferSelect> = [];
    for (const orig of originalEntries) {
      const dOrigQty = toDecimal(orig.qtyDelta);
      const dNegQty = dOrigQty.negated();
      const entry = await this.recordMovement(tx, {
        companyId: params.companyId,
        branchId: orig.branchId,
        warehouseId: orig.warehouseId,
        itemId: orig.itemId,
        voucherType: params.voucherType,
        voucherId: reversalVoucherId,
        voucherNumber: formattedNumber,
        postingDate: reversalDate,
        qtyDelta: roundQty(dNegQty),
        unitCost: dNegQty.gt(0) ? orig.unitCost : undefined,
        overrideUnitCost: dNegQty.lt(0) ? orig.unitCost : undefined,
        exactTotalCost: orig.totalCost,
        isReversal: true,
        reversalOfEntryId: orig.id,
        skipServiceItems: false,
        createdByUserId: params.actorUserId,
      });
      if (entry) {
        reversalEntries.push(entry);
      }
    }

    await this.auditService.log(tx, {
      companyId: params.companyId,
      branchId: originalEntries[0]!.branchId,
      actorUserId: params.actorUserId,
      entityType: params.voucherType,
      entityId: params.voucherId,
      action: 'REVERSE',
      beforeData: { voucherNumber: originalEntries[0]!.voucherNumber },
      afterData: {
        reversalVoucherId,
        reversalVoucherNumber: formattedNumber,
        reason: params.reason ?? null,
        entryCount: reversalEntries.length,
      },
      correlationId: params.correlationId ?? null,
      ipAddress: params.ipAddress ?? null,
    });

    return {
      voucherId: params.voucherId,
      reversalVoucherId,
      voucherType: params.voucherType,
      voucherNumber: formattedNumber,
      entries: reversalEntries,
    };
  }

  // =========================================================================
  // Endpoint Operations (Balances, Ledger, Adjustments, Transfers, Reverse)
  // =========================================================================

  async listBalances(ctx: RequestContextData, query: ListBalancesQueryDto) {
    const conditions: SqlCondition[] = [
      eq(stockBalances.companyId, ctx.companyId),
    ];

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return [];
      }
      conditions.push(inArray(warehouses.branchId, allowed));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(warehouses.branchId, query.branchId));
    }
    if (query.warehouseId) {
      conditions.push(eq(stockBalances.warehouseId, query.warehouseId));
    }
    if (query.itemId) {
      conditions.push(eq(stockBalances.itemId, query.itemId));
    }

    return this.db
      .select({
        id: stockBalances.id,
        companyId: stockBalances.companyId,
        warehouseId: stockBalances.warehouseId,
        itemId: stockBalances.itemId,
        qtyOnHand: stockBalances.qtyOnHand,
        avgUnitCost: stockBalances.avgUnitCost,
        totalValue: stockBalances.totalValue,
        updatedAt: stockBalances.updatedAt,
      })
      .from(stockBalances)
      .innerJoin(warehouses, eq(stockBalances.warehouseId, warehouses.id))
      .where(and(...conditions))
      .orderBy(asc(stockBalances.warehouseId), asc(stockBalances.itemId));
  }

  async listLedger(ctx: RequestContextData, query: ListLedgerQueryDto) {
    const conditions: SqlCondition[] = [
      eq(stockLedgerEntries.companyId, ctx.companyId),
    ];

    if (ctx.effectiveScope === 'BRANCH') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          items: [],
          total: 0,
          page: query.page,
          pageSize: query.pageSize,
        };
      }
      conditions.push(inArray(stockLedgerEntries.branchId, allowed));
    } else if (ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          items: [],
          total: 0,
          page: query.page,
          pageSize: query.pageSize,
        };
      }
      conditions.push(inArray(stockLedgerEntries.branchId, allowed));
      conditions.push(eq(stockLedgerEntries.createdByUserId, ctx.userId));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(stockLedgerEntries.branchId, query.branchId));
    }
    if (query.warehouseId) {
      conditions.push(eq(stockLedgerEntries.warehouseId, query.warehouseId));
    }
    if (query.itemId) {
      conditions.push(eq(stockLedgerEntries.itemId, query.itemId));
    }
    if (query.voucherType) {
      conditions.push(eq(stockLedgerEntries.voucherType, query.voucherType));
    }
    if (query.voucherId) {
      conditions.push(eq(stockLedgerEntries.voucherId, query.voucherId));
    }
    const from = query.from ?? query.fromDate;
    const to = query.to ?? query.toDate;
    if (from) {
      conditions.push(gte(stockLedgerEntries.postingDate, from));
    }
    if (to) {
      conditions.push(lte(stockLedgerEntries.postingDate, to));
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(stockLedgerEntries)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(stockLedgerEntries)
      .where(whereClause)
      .orderBy(
        desc(stockLedgerEntries.postingDate),
        desc(stockLedgerEntries.createdAt),
      )
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: Number(countRow?.count ?? rows.length),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async createAdjustment(ctx: RequestContextData, dto: StockAdjustmentDto) {
    const warehouse = await this.warehousesService.getWarehouseOrThrow(
      this.db,
      ctx.companyId,
      dto.warehouseId,
    );
    assertBranchAccess(ctx, warehouse.branchId);
    if (dto.branchId) {
      assertBranchAccess(ctx, dto.branchId);
    }

    const branchId = dto.branchId ?? warehouse.branchId;

    return withTransaction(this.db, async (tx) => {
      await this.orgService.requireOpenFiscalPeriod(
        tx,
        ctx.companyId,
        dto.postingDate,
      );

      const voucherId = randomUUID();
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'STKA',
        date: dto.postingDate,
      });

      await this.preLockBalances(
        tx,
        ctx.companyId,
        dto.lines.map((line) => ({
          warehouseId: warehouse.id,
          itemId: line.itemId,
        })),
      );

      const sortedLines = [...dto.lines].sort((a, b) =>
        a.itemId.localeCompare(b.itemId),
      );

      const entries: Array<typeof stockLedgerEntries.$inferSelect> = [];
      for (const line of sortedLines) {
        const entry = await this.recordMovement(tx, {
          companyId: ctx.companyId,
          branchId,
          warehouseId: warehouse.id,
          itemId: line.itemId,
          uomId: line.uomId,
          voucherType: 'STOCK_ADJUSTMENT',
          voucherId,
          voucherNumber: formattedNumber,
          postingDate: dto.postingDate,
          qtyDelta: line.qtyDelta,
          unitCost: line.unitCost,
          skipServiceItems: false,
          createdByUserId: ctx.userId,
        });
        if (entry) {
          entries.push(entry);
        }
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId,
        actorUserId: ctx.userId,
        entityType: 'STOCK_ADJUSTMENT',
        entityId: voucherId,
        action: 'POST',
        afterData: {
          voucherNumber: formattedNumber,
          warehouseId: warehouse.id,
          reason: dto.reason,
          entryCount: entries.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        voucherId,
        voucherType: 'STOCK_ADJUSTMENT',
        voucherNumber: formattedNumber,
        entries,
      };
    });
  }

  async createTransfer(ctx: RequestContextData, dto: StockTransferDto) {
    if (dto.fromWarehouseId === dto.toWarehouseId) {
      throw new UnprocessableEntityException(
        'Source and destination warehouses must be different',
      );
    }

    const fromWh = await this.warehousesService.getWarehouseOrThrow(
      this.db,
      ctx.companyId,
      dto.fromWarehouseId,
    );
    const toWh = await this.warehousesService.getWarehouseOrThrow(
      this.db,
      ctx.companyId,
      dto.toWarehouseId,
    );

    assertBranchAccess(ctx, fromWh.branchId);
    assertBranchAccess(ctx, toWh.branchId);
    if (dto.branchId) {
      assertBranchAccess(ctx, dto.branchId);
    }

    const sequenceBranchId = dto.branchId ?? fromWh.branchId;

    return withTransaction(this.db, async (tx) => {
      await this.orgService.requireOpenFiscalPeriod(
        tx,
        ctx.companyId,
        dto.postingDate,
      );

      const voucherId = randomUUID();
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId: sequenceBranchId,
        docType: 'STKT',
        date: dto.postingDate,
      });

      const lockPairs: Array<{ warehouseId: string; itemId: string }> = [];
      for (const line of dto.lines) {
        lockPairs.push({ warehouseId: fromWh.id, itemId: line.itemId });
        lockPairs.push({ warehouseId: toWh.id, itemId: line.itemId });
      }
      await this.preLockBalances(tx, ctx.companyId, lockPairs);

      const sortedLines = [...dto.lines].sort((a, b) =>
        a.itemId.localeCompare(b.itemId),
      );

      const entries: Array<typeof stockLedgerEntries.$inferSelect> = [];
      for (const line of sortedLines) {
        const dNegQty = toDecimal(line.qty).negated();
        const outEntry = await this.recordMovement(tx, {
          companyId: ctx.companyId,
          branchId: fromWh.branchId,
          warehouseId: fromWh.id,
          itemId: line.itemId,
          uomId: line.uomId,
          voucherType: 'STOCK_TRANSFER',
          voucherId,
          voucherNumber: formattedNumber,
          postingDate: dto.postingDate,
          qtyDelta: roundQty(dNegQty),
          skipServiceItems: false,
          createdByUserId: ctx.userId,
        });
        if (!outEntry) {
          continue;
        }
        entries.push(outEntry);

        const inQtyBase = toDecimal(outEntry.qtyDelta).abs();
        const inEntry = await this.recordMovement(tx, {
          companyId: ctx.companyId,
          branchId: toWh.branchId,
          warehouseId: toWh.id,
          itemId: line.itemId,
          voucherType: 'STOCK_TRANSFER',
          voucherId,
          voucherNumber: formattedNumber,
          postingDate: dto.postingDate,
          qtyDelta: roundQty(inQtyBase),
          unitCost: outEntry.unitCost,
          exactTotalCost: outEntry.totalCost,
          skipServiceItems: false,
          createdByUserId: ctx.userId,
        });
        if (inEntry) {
          entries.push(inEntry);
        }
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: sequenceBranchId,
        actorUserId: ctx.userId,
        entityType: 'STOCK_TRANSFER',
        entityId: voucherId,
        action: 'POST',
        afterData: {
          voucherNumber: formattedNumber,
          fromWarehouseId: fromWh.id,
          toWarehouseId: toWh.id,
          notes: dto.notes ?? null,
          entryCount: entries.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        voucherId,
        voucherType: 'STOCK_TRANSFER',
        voucherNumber: formattedNumber,
        entries,
      };
    });
  }

  async reverseVoucherEndpoint(
    ctx: RequestContextData,
    voucherType: string,
    voucherId: string,
    dto: ReverseStockVoucherDto,
  ) {
    const existingEntries = await this.db
      .select({ branchId: stockLedgerEntries.branchId })
      .from(stockLedgerEntries)
      .where(
        and(
          eq(stockLedgerEntries.companyId, ctx.companyId),
          eq(stockLedgerEntries.voucherType, voucherType),
          eq(stockLedgerEntries.voucherId, voucherId),
        ),
      );

    if (existingEntries.length === 0) {
      throw new NotFoundException(
        `No stock ledger entries found for ${voucherType}/${voucherId}`,
      );
    }

    for (const entry of existingEntries) {
      assertBranchAccess(ctx, entry.branchId);
    }

    return withTransaction(this.db, async (tx) =>
      this.reverseVoucher(tx, {
        companyId: ctx.companyId,
        voucherType,
        voucherId,
        actorUserId: ctx.userId,
        postingDate: dto.postingDate,
        reason: dto.reason,
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      }),
    );
  }
}
