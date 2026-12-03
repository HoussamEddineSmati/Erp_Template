import { toDecimal } from '@erp/shared/money';
import { isPositiveDecimalString } from './format';

export interface StockLineDraft {
  key: string;
  itemId: string;
  /** Adjustment: signed delta. Transfer: positive quantity. */
  qty: string;
  /** Adjustment only (optional). */
  unitCost: string;
}

export type InventoryPayloadError =
  | 'warehouse'
  | 'sameWarehouse'
  | 'reason'
  | 'date'
  | 'lines';

export type InventoryPayloadResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: InventoryPayloadError };

function isNonZeroDecimal(value: string): boolean {
  try {
    return !toDecimal(value.trim() === '' ? '0' : value).isZero();
  } catch {
    return false;
  }
}

/** A row the user never touched (ignored). Any partially filled row is a validation error. */
function isBlankLine(l: StockLineDraft): boolean {
  return l.itemId === '' && l.qty.trim() === '' && l.unitCost.trim() === '';
}

function isValidOptionalCost(value: string): boolean {
  const text = value.trim();
  return text === '' || /^\d{1,15}(\.\d{1,4})?$/.test(text);
}

export function buildAdjustmentPayload(input: {
  warehouseId: string;
  postingDate: string;
  reason: string;
  lines: ReadonlyArray<StockLineDraft>;
}): InventoryPayloadResult {
  if (input.warehouseId === '') {
    return { ok: false, error: 'warehouse' };
  }
  if (input.postingDate === '') {
    return { ok: false, error: 'date' };
  }
  if (input.reason.trim().length < 2) {
    return { ok: false, error: 'reason' };
  }
  const used = input.lines.filter((l) => !isBlankLine(l));
  if (
    used.length === 0 ||
    used.some((l) => l.itemId === '' || !isNonZeroDecimal(l.qty) || !isValidOptionalCost(l.unitCost))
  ) {
    return { ok: false, error: 'lines' };
  }
  const lines = used.map((l) => ({
    itemId: l.itemId,
    qtyDelta: l.qty.trim(),
    ...(l.unitCost.trim() !== '' ? { unitCost: l.unitCost.trim() } : {}),
  }));
  return {
    ok: true,
    payload: {
      warehouseId: input.warehouseId,
      postingDate: input.postingDate,
      reason: input.reason.trim(),
      lines,
    },
  };
}

export function buildTransferPayload(input: {
  fromWarehouseId: string;
  toWarehouseId: string;
  postingDate: string;
  notes: string;
  lines: ReadonlyArray<StockLineDraft>;
}): InventoryPayloadResult {
  if (input.fromWarehouseId === '' || input.toWarehouseId === '') {
    return { ok: false, error: 'warehouse' };
  }
  if (input.fromWarehouseId === input.toWarehouseId) {
    return { ok: false, error: 'sameWarehouse' };
  }
  if (input.postingDate === '') {
    return { ok: false, error: 'date' };
  }
  const used = input.lines.filter((l) => !isBlankLine(l));
  if (used.length === 0 || used.some((l) => l.itemId === '' || !isPositiveDecimalString(l.qty))) {
    return { ok: false, error: 'lines' };
  }
  const lines = used.map((l) => ({ itemId: l.itemId, qty: l.qty.trim() }));
  const notes = input.notes.trim();
  return {
    ok: true,
    payload: {
      fromWarehouseId: input.fromWarehouseId,
      toWarehouseId: input.toWarehouseId,
      postingDate: input.postingDate,
      ...(notes !== '' ? { notes } : {}),
      lines,
    },
  };
}
