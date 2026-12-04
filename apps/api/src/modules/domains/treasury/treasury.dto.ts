import { z } from 'zod';
import {
  bankCashTypeSchema,
  createBankCashAccountSchema,
  createPaymentEntrySchema,
  currencyCodeSchema,
  isoDateSchema,
  nonNegativeMoneySchema,
  paginationQuerySchema,
  paymentAllocationInputSchema,
  paymentMethodSchema,
  paymentTargetTypeSchema,
  paymentTypeSchema,
  positiveDecimalSchema,
  toDecimal,
  uuidSchema,
} from '@erp/shared';

export {
  bankCashTypeSchema,
  createBankCashAccountSchema,
  createPaymentEntrySchema,
  paymentAllocationInputSchema,
  paymentMethodSchema,
  paymentTargetTypeSchema,
  paymentTypeSchema,
};

/** Upper bounds on client-controlled collections (R2: zod .max() on arrays/records). */
const MAX_ALLOCATIONS = 200;
const MAX_CUSTOM_DATA_KEYS = 100;

const boundedCustomDataSchema = z
  .record(z.unknown())
  .refine((rec) => Object.keys(rec).length <= MAX_CUSTOM_DATA_KEYS, {
    message: `customData cannot contain more than ${MAX_CUSTOM_DATA_KEYS} keys`,
  });

function hasDuplicateAllocationTargets(
  allocations: ReadonlyArray<{ targetType: string; targetId: string }>,
): boolean {
  const seen = new Set<string>();
  for (const alloc of allocations) {
    const key = `${alloc.targetType}:${alloc.targetId}`;
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
  }
  return false;
}

function isAllocationSumWithinAmount(
  amount: string,
  allocations: ReadonlyArray<{ allocatedAmount: string }>,
): boolean {
  if (allocations.length === 0) {
    return true;
  }
  try {
    const paymentAmount = toDecimal(amount);
    let totalAllocated = toDecimal('0');
    for (const allocation of allocations) {
      totalAllocated = totalAllocated.plus(toDecimal(allocation.allocatedAmount));
    }
    return totalAllocated.lte(paymentAmount);
  } catch {
    return false;
  }
}

export const createBankCashAccountBodySchema = z.object({
  branchId: uuidSchema.optional(),
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  accountType: bankCashTypeSchema,
  glAccountId: uuidSchema,
  currencyCode: currencyCodeSchema.optional(),
  bankName: z.string().trim().max(200).optional(),
  iban: z.string().trim().max(64).optional(),
});

export const updateBankCashAccountSchema = z
  .object({
    code: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    accountType: bankCashTypeSchema.optional(),
    glAccountId: uuidSchema.optional(),
    currencyCode: currencyCodeSchema.optional(),
    bankName: z.string().trim().max(200).nullable().optional(),
    iban: z.string().trim().max(64).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

const booleanQuerySchema = z.preprocess((val) => {
  if (val === 'true' || val === '1' || val === true) return true;
  if (val === 'false' || val === '0' || val === false) return false;
  if (val === undefined || val === '') return undefined;
  return val;
}, z.boolean().default(false));

export const listBankCashAccountsQuerySchema = paginationQuerySchema.extend({
  branchId: uuidSchema.optional(),
  accountType: bankCashTypeSchema.optional(),
  includeInactive: booleanQuerySchema,
});

export const createPaymentEntryBodySchema = z
  .object({
    branchId: uuidSchema.optional(),
    paymentType: paymentTypeSchema,
    partnerId: uuidSchema,
    bankCashAccountId: uuidSchema,
    paymentDate: isoDateSchema,
    paymentMethod: paymentMethodSchema.default('BANK_TRANSFER'),
    referenceNo: z.string().trim().max(64).optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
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
    customData: boundedCustomDataSchema.default({}),
    allocations: z.array(paymentAllocationInputSchema).max(MAX_ALLOCATIONS).default([]),
  })
  .refine(
    (data) => !hasDuplicateAllocationTargets(data.allocations),
    {
      message: 'Duplicate allocation targets (targetType, targetId) are not allowed',
      path: ['allocations'],
    },
  )
  .refine(
    (data) => isAllocationSumWithinAmount(data.amount, data.allocations),
    {
      message: 'Total allocated amount cannot exceed payment amount',
      path: ['allocations'],
    },
  );

export const updatePaymentEntrySchema = z
  .object({
    partnerId: uuidSchema.optional(),
    bankCashAccountId: uuidSchema.optional(),
    paymentDate: isoDateSchema.optional(),
    paymentMethod: paymentMethodSchema.optional(),
    referenceNo: z.string().trim().max(64).nullable().optional(),
    currencyCode: currencyCodeSchema.optional(),
    exchangeRate: positiveDecimalSchema.optional(),
    amount: nonNegativeMoneySchema
      .refine(
        (val) => {
          try {
            return toDecimal(val).gt(0);
          } catch {
            return false;
          }
        },
        'Payment amount must be positive',
      )
      .optional(),
    memo: z.string().trim().max(1000).nullable().optional(),
    customData: boundedCustomDataSchema.optional(),
    allocations: z.array(paymentAllocationInputSchema).max(MAX_ALLOCATIONS).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  })
  .refine(
    (data) => !data.allocations || !hasDuplicateAllocationTargets(data.allocations),
    {
      message: 'Duplicate allocation targets (targetType, targetId) are not allowed',
      path: ['allocations'],
    },
  )
  .refine(
    (data) =>
      data.amount === undefined ||
      data.allocations === undefined ||
      isAllocationSumWithinAmount(data.amount, data.allocations),
    {
      message: 'Total allocated amount cannot exceed payment amount',
      path: ['allocations'],
    },
  );

export const paymentStatusQuerySchema = z.enum([
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED',
]);

export const listPaymentsQuerySchema = paginationQuerySchema.extend({
  paymentType: paymentTypeSchema.optional(),
  status: paymentStatusQuerySchema.optional(),
  partnerId: uuidSchema.optional(),
  bankCashAccountId: uuidSchema.optional(),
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

export const postPaymentEntrySchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    postingDate: isoDateSchema.optional(),
  }),
);

export const reversePaymentEntrySchema = z.preprocess(
  (val) => (val === undefined || val === null ? {} : val),
  z.object({
    reason: z.string().trim().max(500).optional(),
    postingDate: isoDateSchema.optional(),
  }),
);

export type CreateBankCashAccountBodyDto = z.infer<
  typeof createBankCashAccountBodySchema
>;
export type UpdateBankCashAccountDto = z.infer<
  typeof updateBankCashAccountSchema
>;
export type ListBankCashAccountsQueryDto = z.infer<
  typeof listBankCashAccountsQuerySchema
>;
export type CreatePaymentEntryBodyDto = z.infer<
  typeof createPaymentEntryBodySchema
>;
export type UpdatePaymentEntryDto = z.infer<typeof updatePaymentEntrySchema>;
export type ListPaymentsQueryDto = z.infer<typeof listPaymentsQuerySchema>;
export type WorkflowCommentBodyDto = z.infer<typeof workflowCommentBodySchema>;
export type PostPaymentEntryDto = z.infer<typeof postPaymentEntrySchema>;
export type ReversePaymentEntryDto = z.infer<typeof reversePaymentEntrySchema>;
