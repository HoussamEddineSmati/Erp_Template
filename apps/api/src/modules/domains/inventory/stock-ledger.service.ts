import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  accounts,
  and,
  asc,
  companies,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  journalEntries,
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
import { PostingEngineService } from '../accounting/posting-engine.service';
import { MasterDataService } from '../master-data/master-data.service';
import type {
  ListBalancesQueryDto,
  ListLedgerQueryDto,
  ReverseStockVoucherDto,
} from './inventory.dto';
import { WarehousesService } from './warehouses.service';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

/** Voucher types that may be reversed through the generic inventory endpoint (R2 B2a). */
export const STOCK_ADJUSTMENT_VOUCHER = 'STOCK_ADJUSTMENT';
export const STOCK_TRANSFER_VOUCHER = 'STOCK_TRANSFER';
const GENERIC_REVERSIBLE_VOUCHERS: Readonly<Record<string, string>> = {
  STOCK_ADJUSTMENT: STOCK_ADJUSTMENT_VOUCHER,
  STKA: STOCK_ADJUSTMENT_VOUCHER,
  STOCK_TRANSFER: STOCK_TRANSFER_VOUCHER,
  STKT: STOCK_TRANSFER_VOUCHER,
};

/** Dedicated gapless series for every stock reversal voucher (R2 M1). */
export const STOCK_REVERSAL_DOC_TYPE = 'STKR';

/** Provenance of the GL entry that mirrors a stock adjustment (R2 B3). */
export const STOCK_ADJUSTMENT_JE_SOURCE_MODULE = 'inventory';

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

/**
 * What recordMovement returns: the persisted ledger row plus `revaluationAmount`, the part of
 * the movement's inventory-value effect that is NOT the movement's own cost (signed; positive =
 * inventory value up). It is already included in `totalCost`, so the ledger sum keeps equalling
 * the balance, and the owning document MUST post the matching GL line:
 *   - negative-stock recovery true-up (inflow crossing from qty < 0 to >= 0): the shortfall units
 *     were costed at the carrying average when issued; the true-up re-prices them at the incoming
 *     cost. Counter-account = COGS (Dr COGS / Cr Inventory when negative).
 *   - rounding residue absorbed by a receipt reversal (R2 m9): counter-account = Inventory
 *     Adjustment. Surfaced through reverseVoucher().journalAdjustmentLines.
 * Zero for every ordinary movement.
 */
export type StockMovementEntry = typeof stockLedgerEntries.$inferSelect & {
  revaluationAmount: string;
};

/** Reads the revaluation off a recordMovement result ('0.0000' when absent, e.g. in test doubles). */
export function revaluationOf(
  entry: { revaluationAmount?: string } | null | undefined,
): string {
  return entry?.revaluationAmount ?? '0.0000';
}

/**
 * A receipt reversal that leaves zero quantity with at most this much value is a rounding
 * residue of the moving-average maths (4-dp money, per-movement rounding), not a consumed
 * receipt: it is absorbed into the reversal entry (R2 m9). Anything larger stays a 409.
 */
export const STOCK_REVERSAL_RESIDUE_TOLERANCE = '0.0100';

/** One balanced-by-the-caller GL line produced from stock value movements. */
export interface StockValueJournalLine {
  accountId: string;
  description: string;
  debit: string;
  credit: string;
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
    // Injected by Nest in every real module graph. Typed optional only so that pre-existing unit
    // harnesses that build the service by hand keep compiling; adjustments require it (see
    // requirePostingEngine).
    private readonly postingEngineService?: PostingEngineService,
  ) {}

  private requirePostingEngine(): PostingEngineService {
    if (!this.postingEngineService) {
      throw new Error(
        'StockLedgerService requires PostingEngineService to mirror stock adjustments into the GL',
      );
    }
    return this.postingEngineService;
  }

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

  /**
   * Records one stock movement under the (company, warehouse, item) balance row lock.
   *
   * Lock order (see docs/architecture/03 section 6): callers pre-lock every balance they touch
   * through preLockBalances BEFORE taking any document / STKA / STKT / STKR counter and BEFORE
   * the journal counter (postEntry / reverseEntry), which is always last.
   *
   * Returns null for skipped SERVICE items, otherwise the ledger row + `revaluationAmount`
   * (see StockMovementEntry): the caller must add the matching GL line to its journal.
   */
  async recordMovement(
    tx: ErpTransaction,
    input: RecordStockMovementInput,
  ): Promise<StockMovementEntry | null> {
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

    // Reversing a receipt that has since been (partly) consumed would drive the position
    // negative: reject with 409 regardless of allowNegativeStock (R2 M2).
    if (input.isReversal && dBaseDelta.lt(0) && dNewQty.lt(0)) {
      throw new ConflictException(
        `Cannot reverse receipt of item '${item.sku}' in warehouse '${input.warehouseId}': it has been partially consumed (onHand=${roundQty(dCurrentQty)}, reversing=${roundQty(dBaseDelta.abs())})`,
      );
    }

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
    // Inventory-value effect beyond the movement's own cost (true-up / absorbed residue); see
    // StockMovementEntry.
    let revaluation: DecimalValue = toDecimal(0);

    if (dBaseDelta.gt(0)) {
      const resolvedIncomingUnitCost =
        converted.baseUnitCost !== undefined
          ? converted.baseUnitCost
          : dCurrentQty.gt(0) && dCurrentAvg.gt(0)
            ? roundMoney(dCurrentAvg)
            : roundMoney(item.standardCost);

      const dInUnitCost = toDecimal(resolvedIncomingUnitCost);
      entryUnitCost = roundMoney(dInUnitCost);

      if (!input.isReversal && dCurrentQty.lt(0) && dNewQty.gte(0)) {
        // Negative-stock recovery (R2 M4): the inflow takes the position from a shortfall back to
        // >= 0. The shortfall units were issued at the carrying cost; the resulting value is
        // re-priced to newQty x incoming unit cost (0 when the position is exactly flat). The
        // difference is folded into this entry's totalCost (so sum(ledger) == balance still
        // holds with a single, self-describing row) and surfaced as `revaluationAmount` for the
        // owning document's journal (Dr/Cr COGS vs Inventory).
        const dBaseTotal =
          input.exactTotalCost !== undefined
            ? toDecimal(roundMoney(input.exactTotalCost))
            : toDecimal(roundMoney(dBaseDelta.mul(dInUnitCost)));
        const dUnitForValue =
          input.exactTotalCost !== undefined
            ? dBaseTotal.div(dBaseDelta)
            : dInUnitCost;
        const dTargetValue = dNewQty.isZero()
          ? toDecimal(0)
          : toDecimal(roundMoney(dNewQty.mul(dUnitForValue)));
        const dEntryTotal = toDecimal(
          roundMoney(dTargetValue.minus(dCurrentVal)),
        );
        revaluation = dEntryTotal.minus(dBaseTotal);
        entryTotalCost = roundMoney(dEntryTotal);
        newQtyStr = roundQty(dNewQty);
        newTotalValueStr = roundMoney(dTargetValue);
        newAvgUnitCostStr = dNewQty.gt(0)
          ? roundMoney(dTargetValue.div(dNewQty))
          : '0.0000';
      } else if (input.exactTotalCost !== undefined) {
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

      // Never leave negative value behind non-negative stock. Ordinary inflows recovering from a
      // shortfall are re-priced above (true-up); what can still reach this guard is a reversal
      // inflow, whose journal is an exact mirror and cannot carry a correction.
      if (dNewQty.gte(0) && toDecimal(newTotalValueStr).lt(0)) {
        throw new UnprocessableEntityException(
          `Stock movement for item '${item.sku}' would leave a negative valuation (${newTotalValueStr}) on a non-negative quantity; post a cost adjustment first`,
        );
      }
    } else {
      const dOutQty = dBaseDelta.abs();
      const dCostPerUnit =
        input.overrideUnitCost !== undefined
          ? toDecimal(input.overrideUnitCost)
          : dCurrentAvg;

      entryUnitCost = roundMoney(dCostPerUnit);

      if (input.exactTotalCost !== undefined) {
        // Reversal of a receipt: take back exactly what the receipt added.
        entryTotalCost = roundMoney(input.exactTotalCost);
        let dNewVal = dCurrentVal.minus(toDecimal(entryTotalCost));
        if (input.isReversal) {
          if (
            dNewQty.isZero() &&
            !dNewVal.isZero() &&
            dNewVal.abs().lte(toDecimal(STOCK_REVERSAL_RESIDUE_TOLERANCE))
          ) {
            // Rounding residue (R2 m9): quantity is exactly flat and what is left is within
            // the absorption tolerance. Take the residue out with the reversal (its totalCost
            // grows/shrinks by it) and report it so the contra journal carries the matching
            // Inventory / Inventory Adjustment correction.
            revaluation = dNewVal.negated();
            entryTotalCost = roundMoney(
              toDecimal(entryTotalCost).plus(dNewVal),
            );
            dNewVal = toDecimal(0);
          } else if (
            dNewVal.lt(0) ||
            (dNewQty.isZero() && !dNewVal.isZero())
          ) {
            throw new ConflictException(
              `Cannot reverse receipt of item '${item.sku}' in warehouse '${input.warehouseId}': it has been partially consumed (resulting value ${roundMoney(dNewVal)} for quantity ${roundQty(dNewQty)})`,
            );
          }
        }
        newQtyStr = roundQty(dNewQty);
        newTotalValueStr = roundMoney(dNewVal);
        newAvgUnitCostStr = dNewQty.isZero()
          ? '0.0000'
          : dNewQty.gt(0) && dNewVal.gte(0)
            ? roundMoney(dNewVal.div(dNewQty))
            : entryUnitCost;
      } else if (dNewQty.isZero()) {
        // Depletion: take out whatever value is left (signed, so the ledger sum always equals
        // the balance and a sign flip can never be introduced).
        entryTotalCost = roundMoney(dCurrentVal);
        newQtyStr = '0.000000';
        newTotalValueStr = '0.0000';
        newAvgUnitCostStr = '0.0000';
      } else {
        entryTotalCost = roundMoney(dOutQty.mul(dCostPerUnit));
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

    return { ...entry, revaluationAmount: roundMoney(revaluation) };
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

    const originalPostingDate = originalEntries[0]!.postingDate;
    const reversalDate = params.postingDate ?? originalPostingDate;
    if (reversalDate < originalPostingDate) {
      throw new UnprocessableEntityException(
        `Reversal date ${reversalDate} cannot precede the original posting date ${originalPostingDate} of stock voucher ${params.voucherType}/${params.voucherId}`,
      );
    }
    await this.orgService.requireOpenFiscalPeriod(
      tx,
      params.companyId,
      reversalDate,
    );

    // Lock order (docs/architecture/03 section 6): source/parent docs (taken by the caller) ->
    // fiscal period FOR SHARE (above) -> stock balances (sorted) -> STKR counter -> journal
    // counter LAST. The stock side therefore runs BEFORE the journal reversal: document
    // reversals call this first and reverse their own journal afterwards, and a stand-alone
    // adjustment/transfer reversal reverses its journal at the very end of this method.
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

    // Reversal vouchers live in their own gapless series (STKR) so they never consume the
    // number range of the document they undo (R2 M1); provisioned on demand for the year (M7).
    const reversalVoucherId = randomUUID();
    await this.sequenceService.ensureSequenceForDate(tx, {
      companyId: params.companyId,
      branchId: originalEntries[0]!.branchId,
      docType: STOCK_REVERSAL_DOC_TYPE,
      date: reversalDate,
    });
    const { formattedNumber } = await this.sequenceService.nextValue(tx, {
      companyId: params.companyId,
      branchId: originalEntries[0]!.branchId,
      docType: STOCK_REVERSAL_DOC_TYPE,
      date: reversalDate,
    });

    const reversalEntries: StockMovementEntry[] = [];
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

    // Rounding residue absorbed by the reversal entries (R2 m9) must also leave the GL: the
    // contra journal mirrors the original entry, so the residue travels as correction lines
    // (Dr/Cr Inventory vs Inventory Adjustment).
    const journalAdjustmentLines = await this.buildValueJournalLines(
      tx,
      params.companyId,
      {
        description: `Reversal rounding residue ${formattedNumber}`,
        entries: reversalEntries,
        mode: 'REVALUATION_ONLY',
        revalOffset: 'INVENTORY_ADJ',
      },
    );

    // A stand-alone adjustment / transfer owns a GL entry: undo it in the same transaction so
    // ledger and stock never diverge (R2 B3). Other voucher types are mirrored by their owning
    // document, which reverses its own journal (passing `journalAdjustmentLines` along).
    let contraJournalEntryId: string | null = null;
    if (
      params.voucherType === STOCK_ADJUSTMENT_VOUCHER ||
      params.voucherType === STOCK_TRANSFER_VOUCHER
    ) {
      const [voucherJe] = await tx
        .select({ id: journalEntries.id, status: journalEntries.status })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.companyId, params.companyId),
            eq(journalEntries.sourceDocType, params.voucherType),
            eq(journalEntries.sourceDocId, params.voucherId),
            isNull(journalEntries.reversalOfEntryId),
          ),
        )
        .limit(1);
      if (voucherJe && voucherJe.status === 'POSTED') {
        const contra = await this.requirePostingEngine().reverseEntry(tx, {
          companyId: params.companyId,
          entryId: voucherJe.id,
          actorUserId: params.actorUserId,
          postingDate: reversalDate,
          reason: params.reason,
          correlationId: params.correlationId ?? null,
          ipAddress: params.ipAddress ?? null,
          ...(journalAdjustmentLines.length > 0
            ? { extraLines: journalAdjustmentLines }
            : {}),
        });
        contraJournalEntryId = contra.id;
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
        contraJournalEntryId,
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
      contraJournalEntryId,
      /**
       * Correction lines the OWNING document must append to its own contra journal
       * (reverseEntry `extraLines`); empty unless a rounding residue was absorbed (R2 m9).
       * Already applied when this method reversed the journal itself (adjustment/transfer).
       */
      journalAdjustmentLines,
    };
  }

  /**
   * Turns stock value movements into GL lines (debit positive / credit negative per account):
   *  - 'ADJUSTMENT'      : Inventory (per item category) for the full signed totalCost, the
   *                        movement's own cost offset to Inventory Adjustment, and any
   *                        `revaluationAmount` offset to `revalOffset`.
   *  - 'REVALUATION_ONLY': only the `revaluationAmount` of each entry (Inventory vs
   *                        `revalOffset`); entries without one contribute nothing.
   * `revalOffset` is COGS for negative-stock true-ups (the shortfall was costed through COGS)
   * and INVENTORY_ADJ for absorbed reversal residue. Returns [] when nothing nets to a line.
   */
  async buildValueJournalLines(
    tx: ErpTransaction,
    companyId: string,
    params: {
      description: string;
      entries: ReadonlyArray<{
        itemId: string;
        qtyDelta: string;
        totalCost: string;
        revaluationAmount?: string;
      }>;
      mode: 'ADJUSTMENT' | 'REVALUATION_ONLY';
      revalOffset: 'COGS' | 'INVENTORY_ADJ';
    },
  ): Promise<StockValueJournalLine[]> {
    const relevant = params.entries.filter(
      (e) =>
        params.mode === 'ADJUSTMENT' ||
        !toDecimal(revaluationOf(e)).isZero(),
    );
    if (relevant.length === 0) {
      return [];
    }

    const companyAccounts = await tx
      .select({
        id: accounts.id,
        code: accounts.code,
        subType: accounts.subType,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, companyId),
          eq(accounts.isActive, true),
          eq(accounts.isGroup, false),
        ),
      );
    const resolveAccount = (opts: {
      preferredAccountId?: string | null;
      subType: string;
      fallbackCode: string;
      label: string;
    }): string => {
      const preferred = opts.preferredAccountId
        ? companyAccounts.find((a) => a.id === opts.preferredAccountId)
        : undefined;
      const match =
        preferred ??
        companyAccounts.find((a) => a.subType === opts.subType) ??
        companyAccounts.find((a) => a.code === opts.fallbackCode);
      if (!match) {
        throw new UnprocessableEntityException(
          `No active leaf GL account found for ${opts.label}`,
        );
      }
      return match.id;
    };

    // signed (debit positive) amount per account, in first-seen order: inventory accounts first
    const net = new Map<string, { amount: DecimalValue; description: string }>();
    const add = (accountId: string, amount: DecimalValue, description: string) => {
      const prev = net.get(accountId);
      net.set(accountId, {
        amount: toDecimal(prev?.amount ?? 0).plus(amount),
        description: prev?.description ?? description,
      });
    };
    const offsets: Array<{
      accountId: string;
      amount: DecimalValue;
      description: string;
    }> = [];

    for (const entry of relevant) {
      const item = await this.masterDataService.getItemOrThrow(
        tx,
        companyId,
        entry.itemId,
      );
      const catAccounts = await this.masterDataService.getCategoryAccounts(
        tx,
        companyId,
        item.categoryId,
      );
      const inventoryAccountId = resolveAccount({
        preferredAccountId: catAccounts.inventoryAccountId,
        subType: 'INVENTORY',
        fallbackCode: '1130',
        label: 'Inventory',
      });
      const dReval = toDecimal(revaluationOf(entry));
      const dSigned = toDecimal(entry.qtyDelta).gt(0)
        ? toDecimal(entry.totalCost)
        : toDecimal(entry.totalCost).negated();
      const dInventoryEffect =
        params.mode === 'ADJUSTMENT' ? dSigned : dReval;
      if (!dInventoryEffect.isZero()) {
        add(inventoryAccountId, dInventoryEffect, params.description);
      }
      if (params.mode === 'ADJUSTMENT') {
        const dBase = dSigned.minus(dReval);
        if (!dBase.isZero()) {
          offsets.push({
            accountId: resolveAccount({
              subType: 'INVENTORY_ADJ',
              fallbackCode: '5120',
              label: 'Inventory Adjustment',
            }),
            amount: dBase.negated(),
            description: params.description,
          });
        }
      }
      if (!dReval.isZero()) {
        offsets.push({
          accountId:
            params.revalOffset === 'COGS'
              ? resolveAccount({
                  preferredAccountId: catAccounts.cogsAccountId,
                  subType: 'COGS',
                  fallbackCode: '5110',
                  label: 'COGS',
                })
              : resolveAccount({
                  subType: 'INVENTORY_ADJ',
                  fallbackCode: '5120',
                  label: 'Inventory Adjustment',
                }),
          amount: dReval.negated(),
          description:
            params.revalOffset === 'COGS'
              ? `${params.description} (negative-stock cost true-up)`
              : params.description,
        });
      }
    }
    for (const o of offsets) {
      add(o.accountId, o.amount, o.description);
    }

    const lines: StockValueJournalLine[] = [];
    for (const [accountId, { amount, description }] of net) {
      const dNet = toDecimal(amount);
      if (dNet.isZero()) {
        continue;
      }
      lines.push({
        accountId,
        description,
        debit: dNet.gt(0) ? roundMoney(dNet) : '0.0000',
        credit: dNet.lt(0) ? roundMoney(dNet.abs()) : '0.0000',
      });
    }
    return lines;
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

      // Lock order: balances (sorted) -> STKA counter -> journal counter (last).
      await this.preLockBalances(
        tx,
        ctx.companyId,
        dto.lines.map((line) => ({
          warehouseId: warehouse.id,
          itemId: line.itemId,
        })),
      );

      const voucherId = randomUUID();
      await this.sequenceService.ensureSequenceForDate(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'STKA',
        date: dto.postingDate,
      });
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'STKA',
        date: dto.postingDate,
      });

      const sortedLines = [...dto.lines].sort((a, b) =>
        a.itemId.localeCompare(b.itemId),
      );

      const entries: StockMovementEntry[] = [];
      for (const line of sortedLines) {
        const entry = await this.recordMovement(tx, {
          companyId: ctx.companyId,
          branchId,
          warehouseId: warehouse.id,
          itemId: line.itemId,
          uomId: line.uomId,
          voucherType: STOCK_ADJUSTMENT_VOUCHER,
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

      const journalEntry = await this.postAdjustmentJournal(tx, ctx, {
        branchId,
        voucherId,
        voucherNumber: formattedNumber,
        postingDate: dto.postingDate,
        reason: dto.reason,
        entries,
      });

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
          journalEntryId: journalEntry?.id ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        voucherId,
        voucherType: STOCK_ADJUSTMENT_VOUCHER,
        voucherNumber: formattedNumber,
        entries,
        journalEntryId: journalEntry?.id ?? null,
        journalEntryNumber: journalEntry?.entryNumber ?? null,
      };
    });
  }

  /**
   * Mirrors a stock adjustment into the GL (R2 B3): Dr Inventory / Cr Inventory Adjustment for a
   * net gain, the reverse for a net loss, amount = sum of the entries' signed total cost. Each
   * item's inventory account comes from its category (fallback: INVENTORY sub-type / 1130);
   * the offset is the INVENTORY_ADJ account (fallback 5120). Returns null when the adjustment
   * carries no value (nothing to post).
   */
  private async postAdjustmentJournal(
    tx: ErpTransaction,
    ctx: RequestContextData,
    params: {
      branchId: string;
      voucherId: string;
      voucherNumber: string;
      postingDate: string;
      reason: string;
      entries: ReadonlyArray<StockMovementEntry>;
    },
  ) {
    // Net gain: Dr Inventory / Cr Inventory Adjustment; net loss: the reverse. A negative-stock
    // recovery true-up inside a positive line (revaluationAmount, R2 M4) is offset to COGS, not
    // to the adjustment account, because the shortfall was originally costed through COGS.
    const lines = await this.buildValueJournalLines(tx, ctx.companyId, {
      description: `Stock adjustment ${params.voucherNumber}`,
      entries: params.entries,
      mode: 'ADJUSTMENT',
      revalOffset: 'COGS',
    });

    if (lines.length < 2) {
      return null;
    }

    return this.requirePostingEngine().postEntry(tx, {
      companyId: ctx.companyId,
      branchId: params.branchId,
      postingDate: params.postingDate,
      sourceModule: STOCK_ADJUSTMENT_JE_SOURCE_MODULE,
      sourceDocType: STOCK_ADJUSTMENT_VOUCHER,
      sourceDocId: params.voucherId,
      sourceDocNumber: params.voucherNumber,
      memo: `Stock adjustment ${params.voucherNumber}: ${params.reason}`,
      postedByUserId: ctx.userId,
      correlationId: ctx.correlationId,
      ipAddress: ctx.ipAddress ?? null,
      lines,
    });
  }

  /**
   * Transfers carry no GL entry in the normal case: the value moves between warehouses of the
   * same company, and an item's inventory account comes from its category, not from the
   * warehouse, so the Inventory control balance is unchanged (R2 B3 / docs/architecture/03
   * section 4). The one exception is the negative-stock true-up at the receiving location (see
   * recordMovement), which posts a Dr/Cr Inventory vs COGS entry.
   */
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

      // Lock order: balances (sorted) -> STKT counter -> journal counter (last).
      const lockPairs: Array<{ warehouseId: string; itemId: string }> = [];
      for (const line of dto.lines) {
        lockPairs.push({ warehouseId: fromWh.id, itemId: line.itemId });
        lockPairs.push({ warehouseId: toWh.id, itemId: line.itemId });
      }
      await this.preLockBalances(tx, ctx.companyId, lockPairs);

      const voucherId = randomUUID();
      await this.sequenceService.ensureSequenceForDate(tx, {
        companyId: ctx.companyId,
        branchId: sequenceBranchId,
        docType: 'STKT',
        date: dto.postingDate,
      });
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId: sequenceBranchId,
        docType: 'STKT',
        date: dto.postingDate,
      });

      const sortedLines = [...dto.lines].sort((a, b) =>
        a.itemId.localeCompare(b.itemId),
      );

      const entries: StockMovementEntry[] = [];
      for (const line of sortedLines) {
        const dNegQty = toDecimal(line.qty).negated();
        const outEntry = await this.recordMovement(tx, {
          companyId: ctx.companyId,
          branchId: fromWh.branchId,
          warehouseId: fromWh.id,
          itemId: line.itemId,
          uomId: line.uomId,
          voucherType: STOCK_TRANSFER_VOUCHER,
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
          voucherType: STOCK_TRANSFER_VOUCHER,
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

      // A transfer is value-neutral for the Inventory control account EXCEPT when the receiving
      // location recovers from a negative position (R2 M4 true-up): then the re-pricing needs the
      // matching Dr/Cr Inventory vs COGS entry.
      const revalLines = await this.buildValueJournalLines(tx, ctx.companyId, {
        description: `Stock transfer ${formattedNumber}`,
        entries,
        mode: 'REVALUATION_ONLY',
        revalOffset: 'COGS',
      });
      const journalEntry =
        revalLines.length >= 2
          ? await this.requirePostingEngine().postEntry(tx, {
              companyId: ctx.companyId,
              branchId: sequenceBranchId,
              postingDate: dto.postingDate,
              sourceModule: STOCK_ADJUSTMENT_JE_SOURCE_MODULE,
              sourceDocType: STOCK_TRANSFER_VOUCHER,
              sourceDocId: voucherId,
              sourceDocNumber: formattedNumber,
              memo: `Stock transfer ${formattedNumber}: negative-stock cost true-up`,
              postedByUserId: ctx.userId,
              correlationId: ctx.correlationId,
              ipAddress: ctx.ipAddress ?? null,
              lines: revalLines,
            })
          : null;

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
          journalEntryId: journalEntry?.id ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        voucherId,
        voucherType: STOCK_TRANSFER_VOUCHER,
        voucherNumber: formattedNumber,
        entries,
        journalEntryId: journalEntry?.id ?? null,
      };
    });
  }

  async reverseVoucherEndpoint(
    ctx: RequestContextData,
    voucherType: string,
    voucherId: string,
    dto: ReverseStockVoucherDto,
  ) {
    // Only stand-alone stock vouchers may be reversed through this endpoint. Vouchers owned by a
    // sales/purchasing/vertical document (DN, SINV, GRN, BILL, SCN, BDN, JOB, ...) must be
    // reversed via that document: reversing only their stock leg desynchronises the document,
    // its journal and the paid/credited amounts (R2 B2a).
    const canonicalVoucherType =
      GENERIC_REVERSIBLE_VOUCHERS[voucherType.trim().toUpperCase()];
    if (!canonicalVoucherType) {
      throw new ConflictException(
        `Stock voucher type '${voucherType}' is owned by its source document; reverse it via that document (only ${STOCK_ADJUSTMENT_VOUCHER} and ${STOCK_TRANSFER_VOUCHER} vouchers can be reversed here)`,
      );
    }
    voucherType = canonicalVoucherType;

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
