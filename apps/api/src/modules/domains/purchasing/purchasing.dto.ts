import { z } from 'zod';
import {
  createPurchaseDocumentSchema,
  currencyCodeSchema,
  isoDateSchema,
  paginationQuerySchema,
  positiveDecimalSchema,
  purchaseDocTypeSchema,
  purchaseDocumentLineSchema,
  uuidSchema,
} from '@erp/shared';
import {
  MAX_CUSTOM_DATA_KEYS,
  MAX_DOCUMENT_LINES,
} from '../commercial-integrity/commercial-integrity';

export {
  createPurchaseDocumentSchema,
  purchaseDocTypeSchema,
  purchaseDocumentLineSchema,
};

const boundedCustomDataSchema = z
  .record(z.unknown())
  .refine((data) => Object.keys(data).length <= MAX_CUSTOM_DATA_KEYS, {
    message: `customData may contain at most ${MAX_CUSTOM_DATA_KEYS} keys`,
  });

export const createPurchaseDocumentBodySchema = z
  .object({
    branchId: uuidSchema.optional(),
    docType: purchaseDocTypeSchema,
    supplierInvoiceNo: z.string().trim().max(64).nullable().optional(),
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema,
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema,
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
    notes: z.string().trim().max(1000).optional(),
    customData: boundedCustomDataSchema.default({}),
    lines: z.array(purchaseDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES),
  })
  .refine((data) => !data.dueDate || data.dueDate >= data.docDate, {
    message: 'dueDate must be on or after docDate',
    path: ['dueDate'],
  });

export const updatePurchaseDocumentSchema = z
  .object({
    supplierInvoiceNo: z.string().trim().max(64).nullable().optional(),
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema.optional(),
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema.optional(),
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
    notes: z.string().trim().max(1000).nullable().optional(),
    customData: boundedCustomDataSchema.optional(),
    lines: z.array(purchaseDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const purchaseDocumentStatusQuerySchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED',
]);

export const listPurchaseDocumentsQuerySchema = paginationQuerySchema.extend({
  docType: purchaseDocTypeSchema.optional(),
  status: purchaseDocumentStatusQuerySchema.optional(),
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

export const postPurchaseDocumentSchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    postingDate: isoDateSchema.optional(),
  }),
);

export const reversePurchaseDocumentSchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    reason: z.string().trim().max(500).optional(),
    postingDate: isoDateSchema.optional(),
  }),
);

export type CreatePurchaseDocumentBodyDto = z.infer<
  typeof createPurchaseDocumentBodySchema
>;
export type UpdatePurchaseDocumentDto = z.infer<
  typeof updatePurchaseDocumentSchema
>;
export type ListPurchaseDocumentsQueryDto = z.infer<
  typeof listPurchaseDocumentsQuerySchema
>;
export type WorkflowCommentBodyDto = z.infer<typeof workflowCommentBodySchema>;
export type PostPurchaseDocumentDto = z.infer<
  typeof postPurchaseDocumentSchema
>;
export type ReversePurchaseDocumentDto = z.infer<
  typeof reversePurchaseDocumentSchema
>;
