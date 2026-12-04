import { z } from 'zod';
import {
  createSalesDocumentSchema,
  currencyCodeSchema,
  isoDateSchema,
  localeSchema,
  paginationQuerySchema,
  positiveDecimalSchema,
  salesDocTypeSchema,
  salesDocumentLineSchema,
  uuidSchema,
} from '@erp/shared';
import {
  MAX_CUSTOM_DATA_KEYS,
  MAX_DOCUMENT_LINES,
} from '../commercial-integrity/commercial-integrity';

export {
  createSalesDocumentSchema,
  salesDocTypeSchema,
  salesDocumentLineSchema,
};

const boundedCustomDataSchema = z
  .record(z.unknown())
  .refine((data) => Object.keys(data).length <= MAX_CUSTOM_DATA_KEYS, {
    message: `customData may contain at most ${MAX_CUSTOM_DATA_KEYS} keys`,
  });

export const createSalesDocumentBodySchema = z
  .object({
    branchId: uuidSchema.optional(),
    docType: salesDocTypeSchema,
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema,
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema,
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    customData: boundedCustomDataSchema.default({}),
    lines: z.array(salesDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES),
  })
  .refine((data) => !data.dueDate || data.dueDate >= data.docDate, {
    message: 'dueDate must be on or after docDate',
    path: ['dueDate'],
  });

export const updateSalesDocumentSchema = z
  .object({
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema.optional(),
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema.optional(),
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    customData: boundedCustomDataSchema.optional(),
    lines: z.array(salesDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const salesDocumentStatusQuerySchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED',
]);

export const listSalesDocumentsQuerySchema = paginationQuerySchema.extend({
  docType: salesDocTypeSchema.optional(),
  status: salesDocumentStatusQuerySchema.optional(),
  partnerId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  fromDate: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
});

export const workflowCommentBodySchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    comment: z.string().trim().max(500).optional(),
  }),
);

export const postSalesDocumentSchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    postingDate: isoDateSchema.optional(),
  }),
);

export const reverseSalesDocumentSchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    reason: z.string().trim().max(500).optional(),
    postingDate: isoDateSchema.optional(),
  }),
);

export const printSalesDocumentQuerySchema = z.object({
  locale: localeSchema.default('en'),
});

export type CreateSalesDocumentBodyDto = z.infer<
  typeof createSalesDocumentBodySchema
>;
export type UpdateSalesDocumentDto = z.infer<typeof updateSalesDocumentSchema>;
export type ListSalesDocumentsQueryDto = z.infer<
  typeof listSalesDocumentsQuerySchema
>;
export type WorkflowCommentBodyDto = z.infer<typeof workflowCommentBodySchema>;
export type PostSalesDocumentDto = z.infer<typeof postSalesDocumentSchema>;
export type ReverseSalesDocumentDto = z.infer<typeof reverseSalesDocumentSchema>;
export type PrintSalesDocumentQueryDto = z.infer<
  typeof printSalesDocumentQuerySchema
>;
