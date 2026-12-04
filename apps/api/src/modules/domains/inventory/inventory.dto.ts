import { z } from 'zod';
import {
  createWarehouseSchema,
  isoDateSchema,
  paginationQuerySchema,
  stockAdjustmentSchema as sharedStockAdjustmentSchema,
  stockTransferSchema as sharedStockTransferSchema,
  uuidSchema,
} from '@erp/shared';

export { createWarehouseSchema };

/** Upper bound on client-controlled line arrays (R2: zod .max() on arrays). */
export const MAX_STOCK_VOUCHER_LINES = 500;

export const stockAdjustmentSchema = sharedStockAdjustmentSchema.extend({
  lines: sharedStockAdjustmentSchema.shape.lines.max(MAX_STOCK_VOUCHER_LINES),
});

export const stockTransferSchema = sharedStockTransferSchema.refine(
  (data) => data.lines.length <= MAX_STOCK_VOUCHER_LINES,
  {
    message: `A transfer cannot contain more than ${MAX_STOCK_VOUCHER_LINES} lines`,
    path: ['lines'],
  },
);

const booleanQuerySchema = z.preprocess((val) => {
  if (val === 'true' || val === true) return true;
  if (val === 'false' || val === false) return false;
  return undefined;
}, z.boolean().optional());

export const updateWarehouseSchema = z
  .object({
    branchId: uuidSchema.optional(),
    code: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const reverseStockVoucherSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  postingDate: isoDateSchema.optional(),
});

export const listWarehousesQuerySchema = z.object({
  branchId: uuidSchema.optional(),
  includeInactive: booleanQuerySchema.default(false),
});

export const listBalancesQuerySchema = z.object({
  warehouseId: uuidSchema.optional(),
  itemId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
});

export const listLedgerQuerySchema = paginationQuerySchema.extend({
  warehouseId: uuidSchema.optional(),
  itemId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  voucherType: z.string().trim().max(64).optional(),
  voucherId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  fromDate: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
});

export type UpdateWarehouseDto = z.infer<typeof updateWarehouseSchema>;
export type ReverseStockVoucherDto = z.infer<typeof reverseStockVoucherSchema>;
export type ListWarehousesQueryDto = z.infer<typeof listWarehousesQuerySchema>;
export type ListBalancesQueryDto = z.infer<typeof listBalancesQuerySchema>;
export type ListLedgerQueryDto = z.infer<typeof listLedgerQuerySchema>;
