import { z } from 'zod';
import { toDecimal } from '../money';
import {
  decimalStringSchema,
  isoDateSchema,
  nonNegativeMoneySchema,
  positiveDecimalSchema,
  uuidSchema,
  MAX_DOCUMENT_LINES,
} from './common.dto';

export const createWarehouseSchema = z.object({
  branchId: uuidSchema,
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  isDefault: z.boolean().default(false),
});

export const stockAdjustmentLineSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema.optional(),
  qtyDelta: decimalStringSchema.refine(
    (val) => {
      try {
        return !toDecimal(val).isZero();
      } catch {
        return false;
      }
    },
    'Adjustment quantity delta cannot be zero',
  ),
  unitCost: nonNegativeMoneySchema.optional(),
});

export const stockAdjustmentSchema = z.object({
  branchId: uuidSchema.optional(),
  warehouseId: uuidSchema,
  postingDate: isoDateSchema,
  reason: z.string().trim().min(2).max(500),
  lines: z.array(stockAdjustmentLineSchema).min(1).max(MAX_DOCUMENT_LINES),
});

export const stockTransferLineSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema.optional(),
  qty: positiveDecimalSchema,
});

export const stockTransferSchema = z
  .object({
    branchId: uuidSchema.optional(),
    fromWarehouseId: uuidSchema,
    toWarehouseId: uuidSchema,
    postingDate: isoDateSchema,
    notes: z.string().trim().max(500).optional(),
    lines: z.array(stockTransferLineSchema).min(1).max(MAX_DOCUMENT_LINES),
  })
  .refine((data) => data.fromWarehouseId !== data.toWarehouseId, {
    message: 'Source and destination warehouses must be different',
    path: ['toWarehouseId'],
  });

export type CreateWarehouseDto = z.infer<typeof createWarehouseSchema>;
export type StockAdjustmentDto = z.infer<typeof stockAdjustmentSchema>;
export type StockTransferDto = z.infer<typeof stockTransferSchema>;
