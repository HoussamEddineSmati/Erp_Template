import { ConflictException, UnprocessableEntityException } from '@nestjs/common';
import { sql } from '@erp/database';
import {
  type DecimalValue,
  convertCurrency,
  roundMoney,
  roundRate,
  toDecimal,
} from '@erp/shared';
import type { DbExecutor } from '../../../common/db/drizzle.tokens';

/**
 * Shared sales/purchasing business-integrity primitives (Tier 5 hardening, M7/F27).
 *
 * Everything in here is decimal-safe (no JS floats) and free of module state so
 * that the sales and purchasing services can apply identical rules to their
 * mirrored document tables.
 */

/** numeric(19,4) holds < 1e15 */
export const MONEY_MAX_EXCLUSIVE = '1000000000000000';
/** numeric(19,6) holds < 1e13 */
export const QTY_MAX_EXCLUSIVE = '10000000000000';

export const MAX_DOCUMENT_LINES = 500;
export const MAX_CUSTOM_DATA_KEYS = 100;

/** Per base-converted journal line the rounding drift is at most 0.00005; we allow 0.0001. */
export const FX_PLUG_PER_LINE = '0.0001';

export function assertMoneyWithinRange(
  value: DecimalValue,
  label: string,
): void {
  if (toDecimal(value).abs().gte(MONEY_MAX_EXCLUSIVE)) {
    throw new UnprocessableEntityException(
      `${label} exceeds the maximum supported monetary amount (< 1,000,000,000,000,000)`,
    );
  }
}

export function assertQtyWithinRange(
  value: DecimalValue,
  label: string,
): void {
  if (toDecimal(value).abs().gte(QTY_MAX_EXCLUSIVE)) {
    throw new UnprocessableEntityException(
      `${label} exceeds the maximum supported quantity (< 10,000,000,000,000)`,
    );
  }
}

/** Document-currency amount -> base-currency amount (4dp, half-up). */
export function toBaseAmount(
  amount: DecimalValue,
  exchangeRate: DecimalValue,
): string {
  return convertCurrency({ amount, exchangeRate });
}

/**
 * Base-currency documents must carry rate 1. Returns '1.000000' when the
 * currency is the company base currency; throws 422 if a different rate was
 * supplied. Foreign currencies are left to the caller.
 */
export function enforceBaseCurrencyRate(
  currencyCode: string,
  baseCurrencyCode: string,
  requestedRate: string | undefined,
): '1.000000' | null {
  if (currencyCode.toUpperCase() !== baseCurrencyCode.toUpperCase()) {
    return null;
  }
  if (
    requestedRate !== undefined &&
    !toDecimal(roundRate(requestedRate)).eq(1)
  ) {
    throw new UnprocessableEntityException(
      `exchangeRate must be 1 for base currency ${baseCurrencyCode.toUpperCase()} documents (got ${requestedRate})`,
    );
  }
  return '1.000000';
}

export function maxFxRoundingPlug(lineCount: number): string {
  return roundMoney(toDecimal(FX_PLUG_PER_LINE).mul(Math.max(lineCount, 1)));
}

export function assertFxPlugWithinBound(
  absDiff: DecimalValue,
  lineCount: number,
  docNumber: string,
): void {
  const bound = maxFxRoundingPlug(lineCount);
  if (toDecimal(absDiff).gt(bound)) {
    throw new UnprocessableEntityException(
      `FX rounding adjustment ${roundMoney(absDiff)} for ${docNumber} exceeds the maximum allowed rounding drift ${bound} (${lineCount} journal lines); the document amounts do not reconcile at its exchange rate`,
    );
  }
}

/** ISO dates (YYYY-MM-DD) compare lexicographically. */
export function assertReversalDateNotBeforeOriginal(
  suppliedPostingDate: string | undefined,
  originalPostingDate: string | null | undefined,
): void {
  if (
    suppliedPostingDate &&
    originalPostingDate &&
    suppliedPostingDate < originalPostingDate
  ) {
    throw new UnprocessableEntityException(
      `Reversal postingDate ${suppliedPostingDate} cannot be earlier than the original posting date ${originalPostingDate}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Lineage (quantity caps) primitives
// ---------------------------------------------------------------------------

export type CommercialFamily = 'sales' | 'purchase';

const FAMILY_TABLES = {
  sales: {
    docs: sql.raw('sales_documents'),
    lines: sql.raw('sales_document_lines'),
  },
  purchase: {
    docs: sql.raw('purchase_documents'),
    lines: sql.raw('purchase_document_lines'),
  },
} as const;

export type QtyByItem = Map<string, string>;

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

export function qtyMapFromLines(
  lines: ReadonlyArray<{ itemId: string; baseQty: string }>,
): QtyByItem {
  const map: QtyByItem = new Map();
  for (const l of lines) {
    const prev = map.get(l.itemId) ?? '0';
    map.set(l.itemId, toDecimal(prev).plus(toDecimal(l.baseQty)).toFixed(6));
  }
  return map;
}

/** Σ base_qty per item on a single document. */
export async function loadLineQtyByItem(
  tx: DbExecutor,
  family: CommercialFamily,
  documentId: string,
): Promise<QtyByItem> {
  const t = FAMILY_TABLES[family];
  const res = await tx.execute(
    sql`SELECT l.item_id AS item_id, COALESCE(SUM(l.base_qty), 0)::text AS qty
        FROM ${t.lines} l
        WHERE l.document_id = ${documentId}
        GROUP BY l.item_id`,
  );
  return rowsToQtyMap(extractRows(res));
}

export interface PostedChildFilter {
  companyId: string;
  sourceId: string;
  /** the document being posted; never counted against itself */
  excludeId: string;
  docType?: string;
  /** only children that move stock (warehouse_id IS NOT NULL) */
  warehouseOnly?: boolean;
  /**
   * also include POSTED children of POSTED grandchildren-of-type `viaDocType`
   * (e.g. invoices raised from deliveries of an order).
   */
  viaDocType?: string;
}

function childPredicate(
  family: CommercialFamily,
  f: PostedChildFilter,
): ReturnType<typeof sql> {
  const t = FAMILY_TABLES[family];
  const viaClause = f.viaDocType
    ? sql` OR d.source_document_id IN (
          SELECT s.id FROM ${t.docs} s
          WHERE s.company_id = ${f.companyId}
            AND s.source_document_id = ${f.sourceId}
            AND s.doc_type = ${f.viaDocType}
            AND s.status = 'POSTED')`
    : sql``;
  const typeClause = f.docType ? sql` AND d.doc_type = ${f.docType}` : sql``;
  const whClause = f.warehouseOnly
    ? sql` AND d.warehouse_id IS NOT NULL`
    : sql``;
  return sql`d.company_id = ${f.companyId}
        AND d.status = 'POSTED'
        AND d.id <> ${f.excludeId}
        AND (d.source_document_id = ${f.sourceId}${viaClause})${typeClause}${whClause}`;
}

/** Σ base_qty per item over POSTED children of `sourceId`. */
export async function sumPostedChildQtyByItem(
  tx: DbExecutor,
  family: CommercialFamily,
  f: PostedChildFilter,
): Promise<QtyByItem> {
  const t = FAMILY_TABLES[family];
  const res = await tx.execute(
    sql`SELECT l.item_id AS item_id, COALESCE(SUM(l.base_qty), 0)::text AS qty
        FROM ${t.docs} d
        JOIN ${t.lines} l ON l.document_id = d.id
        WHERE ${childPredicate(family, f)}
        GROUP BY l.item_id`,
  );
  return rowsToQtyMap(extractRows(res));
}

export interface PostedChildRow {
  id: string;
  doc_type: string;
  doc_number: string;
}

/** POSTED children (any type unless filtered) of `sourceId`. */
export async function listPostedChildren(
  tx: DbExecutor,
  family: CommercialFamily,
  f: PostedChildFilter,
): Promise<PostedChildRow[]> {
  const t = FAMILY_TABLES[family];
  const res = await tx.execute(
    sql`SELECT d.id AS id, d.doc_type AS doc_type, d.doc_number AS doc_number
        FROM ${t.docs} d
        WHERE ${childPredicate(family, f)}
        ORDER BY d.doc_number
        LIMIT 20`,
  );
  return extractRows<PostedChildRow>(res);
}

function rowsToQtyMap(rows: Array<{ item_id: string; qty: string }>): QtyByItem {
  const map: QtyByItem = new Map();
  for (const r of rows) {
    map.set(r.item_id, toDecimal(r.qty).toFixed(6));
  }
  return map;
}

/**
 * Throws 422 unless, for every item, `used + requested <= capacity`.
 * Items that do not appear on the source document have capacity 0.
 */
export function assertQtyWithinCapacity(opts: {
  requested: QtyByItem;
  capacity: QtyByItem;
  used: QtyByItem;
  /** e.g. 'ordered', 'delivered', 'invoiced', 'received', 'billed' */
  capacityLabel: string;
  /** e.g. 'delivered', 'invoiced', 'credited' */
  usedLabel: string;
}): void {
  for (const [itemId, qty] of opts.requested.entries()) {
    const cap = toDecimal(opts.capacity.get(itemId) ?? '0');
    const used = toDecimal(opts.used.get(itemId) ?? '0');
    const total = used.plus(toDecimal(qty));
    if (total.gt(cap)) {
      throw new UnprocessableEntityException(
        `Item ${itemId}: ${opts.usedLabel} quantity ${total.toFixed(6)} (already ${used.toFixed(6)} + this document ${toDecimal(qty).toFixed(6)}) exceeds ${opts.capacityLabel} quantity ${cap.toFixed(6)} on the source document`,
      );
    }
  }
}

/** Conflict (409) when any listed posted child exists. */
export function assertNoPostedChildren(
  children: ReadonlyArray<PostedChildRow>,
  message: string,
): void {
  if (children.length > 0) {
    const refs = children.map((c) => c.doc_number).join(', ');
    throw new ConflictException(`${message}: ${refs}`);
  }
}
