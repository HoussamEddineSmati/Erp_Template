import { z } from 'zod';
import { toDecimal } from '../money';
import {
  currencyCodeSchema,
  customDataSchema,
  isoDateSchema,
  nonNegativeMoneySchema,
  positiveDecimalSchema,
  uuidSchema,
  MAX_DOCUMENT_LINES,
} from './common.dto';

export const salesDocTypeSchema = z.enum([
  'QUOTATION',
  'ORDER',
  'DELIVERY',
  'INVOICE',
  'CREDIT_NOTE',
]);

export const salesDocumentLineSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema,
  description: z.string().trim().max(500).optional(),
  qty: positiveDecimalSchema,
  unitPrice: nonNegativeMoneySchema,
  discountAmount: nonNegativeMoneySchema.default('0.0000'),
  taxId: uuidSchema.nullable().optional(),
});

export const createSalesDocumentSchema = z
  .object({
    branchId: uuidSchema.optional(),
    docType: salesDocTypeSchema,
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema,
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema,
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.default('SAR'),
    exchangeRate: positiveDecimalSchema.default('1.000000'),
    notes: z.string().trim().max(1000).optional(),
    customData: customDataSchema,
    lines: z.array(salesDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES),
  })
  .refine((data) => !data.dueDate || data.dueDate >= data.docDate, {
    message: 'dueDate must be on or after docDate',
    path: ['dueDate'],
  });

export const purchaseDocTypeSchema = z.enum([
  'ORDER',
  'RECEIPT',
  'BILL',
  'DEBIT_NOTE',
]);

export const purchaseDocumentLineSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema,
  description: z.string().trim().max(500).optional(),
  qty: positiveDecimalSchema,
  unitPrice: nonNegativeMoneySchema,
  discountAmount: nonNegativeMoneySchema.default('0.0000'),
  taxId: uuidSchema.nullable().optional(),
});

export const createPurchaseDocumentSchema = z
  .object({
    branchId: uuidSchema.optional(),
    docType: purchaseDocTypeSchema,
    supplierInvoiceNo: z.string().trim().max(64).optional(),
    sourceDocumentId: uuidSchema.nullable().optional(),
    partnerId: uuidSchema,
    warehouseId: uuidSchema.nullable().optional(),
    docDate: isoDateSchema,
    dueDate: isoDateSchema.nullable().optional(),
    currencyCode: currencyCodeSchema.default('SAR'),
    exchangeRate: positiveDecimalSchema.default('1.000000'),
    notes: z.string().trim().max(1000).optional(),
    customData: customDataSchema,
    lines: z.array(purchaseDocumentLineSchema).min(1).max(MAX_DOCUMENT_LINES),
  })
  .refine((data) => !data.dueDate || data.dueDate >= data.docDate, {
    message: 'dueDate must be on or after docDate',
    path: ['dueDate'],
  });

export const bankCashTypeSchema = z.enum(['BANK', 'CASH']);

export const createBankCashAccountSchema = z.object({
  branchId: uuidSchema.optional(),
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  accountType: bankCashTypeSchema,
  glAccountId: uuidSchema,
  currencyCode: currencyCodeSchema.default('SAR'),
  bankName: z.string().trim().max(200).optional(),
  iban: z.string().trim().max(64).optional(),
});

export const paymentTypeSchema = z.enum(['RECEIPT', 'PAYMENT']);
export const paymentMethodSchema = z.enum([
  'CASH',
  'BANK_TRANSFER',
  'CHEQUE',
  'CARD',
]);
export const paymentTargetTypeSchema = z.enum([
  'SALES_INVOICE',
  'SUPPLIER_BILL',
]);

export const paymentAllocationInputSchema = z.object({
  targetType: paymentTargetTypeSchema,
  targetId: uuidSchema,
  allocatedAmount: nonNegativeMoneySchema.refine(
    (val) => {
      try {
        return toDecimal(val).gt(0);
      } catch {
        return false;
      }
    },
    'Allocated amount must be positive',
  ),
});

export const createPaymentEntrySchema = z
  .object({
    branchId: uuidSchema.optional(),
    paymentType: paymentTypeSchema,
    partnerId: uuidSchema,
    bankCashAccountId: uuidSchema,
    paymentDate: isoDateSchema,
    paymentMethod: paymentMethodSchema.default('BANK_TRANSFER'),
    referenceNo: z.string().trim().max(64).optional(),
    currencyCode: currencyCodeSchema.default('SAR'),
    exchangeRate: positiveDecimalSchema.default('1.000000'),
    amount: nonNegativeMoneySchema.refine(
      (val) => {
        try {
          return toDecimal(val).gt(0);
        } catch {
          return false;
        }
      },
      'Payment amount must be positive',
    ),
    memo: z.string().trim().max(1000).optional(),
    customData: customDataSchema,
    allocations: z.array(paymentAllocationInputSchema).max(MAX_DOCUMENT_LINES).default([]),
  })
  .refine(
    (data) => {
      if (data.allocations.length === 0) {
        return true;
      }
      try {
        const paymentAmount = toDecimal(data.amount);
        let totalAllocated = toDecimal('0');
        for (const allocation of data.allocations) {
          totalAllocated = totalAllocated.plus(toDecimal(allocation.allocatedAmount));
        }
        return totalAllocated.lte(paymentAmount);
      } catch {
        return false;
      }
    },
    {
      message: 'Total allocated amount cannot exceed payment amount',
      path: ['allocations'],
    },
  );

export type CreateSalesDocumentDto = z.infer<typeof createSalesDocumentSchema>;
export type CreatePurchaseDocumentDto = z.infer<typeof createPurchaseDocumentSchema>;
export type CreateBankCashAccountDto = z.infer<typeof createBankCashAccountSchema>;
export type CreatePaymentEntryDto = z.infer<typeof createPaymentEntrySchema>;
