import {
  DOCUMENT_STATUSES,
  customDataSchema,
  isoDateSchema,
  nonNegativeMoneySchema,
  paginationQuerySchema,
  positiveDecimalSchema,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';

export const createJobOrderPartSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema.optional(),
  qty: positiveDecimalSchema,
});

export const createJobOrderBodySchema = z.object({
  branchId: uuidSchema.optional(),
  partnerId: uuidSchema,
  warehouseId: uuidSchema.nullable().optional(),
  titleEn: z.string().trim().min(1).max(200),
  titleAr: z.string().trim().min(1).max(200),
  scheduledDate: isoDateSchema,
  laborFee: nonNegativeMoneySchema.default('0.0000'),
  notes: z.string().trim().max(2000).nullable().optional(),
  customData: customDataSchema,
  parts: z.array(createJobOrderPartSchema).default([]),
});

export const listJobOrdersQuerySchema = paginationQuerySchema.extend({
  status: z.enum(DOCUMENT_STATUSES).optional(),
  branchId: uuidSchema.optional(),
  partnerId: uuidSchema.optional(),
});

export const completeJobOrderSchema = z.preprocess(
  (value) => (value === undefined || value === null ? {} : value),
  z.object({
    completionDate: isoDateSchema.optional(),
  }),
);

export const reverseJobOrderSchema = z.preprocess(
  (value) => (value === undefined || value === null ? {} : value),
  z.object({
    reason: z.string().trim().max(500).optional(),
    postingDate: isoDateSchema.optional(),
  }),
);

export type CreateJobOrderPartDto = z.infer<typeof createJobOrderPartSchema>;
export type CreateJobOrderBodyDto = z.infer<typeof createJobOrderBodySchema>;
export type ListJobOrdersQueryDto = z.infer<typeof listJobOrdersQuerySchema>;
export type CompleteJobOrderDto = z.infer<typeof completeJobOrderSchema>;
export type ReverseJobOrderDto = z.infer<typeof reverseJobOrderSchema>;
