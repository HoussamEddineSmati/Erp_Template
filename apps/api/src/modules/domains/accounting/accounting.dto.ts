import { z } from 'zod';
import {
  accountTypeSchema,
  createAccountSchema,
  createExchangeRateSchema,
  createJournalEntrySchema,
  createTaxRateSchema,
  currencyCodeSchema,
  isoDateSchema,
  normalBalanceSchema,
  paginationQuerySchema,
  uuidSchema,
} from '@erp/shared';

export { createAccountSchema, createExchangeRateSchema, createTaxRateSchema };

/** Upper bounds on client-controlled collections (R2: zod .max() on arrays/records). */
export const MAX_JOURNAL_LINES = 500;
const MAX_CUSTOM_DATA_KEYS = 100;

/**
 * Body of POST /accounting/journals. Provenance (sourceModule / sourceDocType / sourceDocId /
 * sourceDocNumber) is server-owned and therefore intentionally absent: unknown keys are stripped,
 * so a client can no longer spoof another module's documents (R2 m1).
 */
export const createManualJournalSchema = createJournalEntrySchema
  .omit({
    sourceModule: true,
    sourceDocType: true,
    sourceDocId: true,
    sourceDocNumber: true,
  })
  .extend({
    lines: createJournalEntrySchema.shape.lines.max(MAX_JOURNAL_LINES),
    customData: createJournalEntrySchema.shape.customData.refine(
      (rec) => Object.keys(rec).length <= MAX_CUSTOM_DATA_KEYS,
      { message: `customData cannot contain more than ${MAX_CUSTOM_DATA_KEYS} keys` },
    ),
  });
export type CreateManualJournalDto = z.infer<typeof createManualJournalSchema>;

const booleanQuerySchema = z.preprocess((val) => {
  if (val === 'true' || val === true) return true;
  if (val === 'false' || val === false) return false;
  return undefined;
}, z.boolean().optional());

export const updateAccountSchema = z
  .object({
    code: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    accountType: accountTypeSchema.optional(),
    subType: z.string().trim().max(32).nullable().optional(),
    parentId: uuidSchema.nullable().optional(),
    isGroup: z.boolean().optional(),
    requiresPartner: z.boolean().optional(),
    normalBalance: normalBalanceSchema.optional(),
    currencyCode: currencyCodeSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const reverseJournalSchema = z.object({
  reason: z.string().trim().max(500).optional(),
  postingDate: isoDateSchema.optional(),
});

export const listAccountsQuerySchema = z.object({
  accountType: accountTypeSchema.optional(),
  isGroup: booleanQuerySchema,
  includeInactive: booleanQuerySchema.default(false),
});

export const listIncludeInactiveAccountingQuerySchema = z.object({
  includeInactive: booleanQuerySchema.default(false),
});

export const listExchangeRatesQuerySchema = z.object({
  fromCurrency: currencyCodeSchema.optional(),
  toCurrency: currencyCodeSchema.optional(),
  effectiveDate: isoDateSchema.optional(),
});

export const journalStatusQuerySchema = z.enum(['POSTED', 'REVERSED']);

export const listJournalsQuerySchema = paginationQuerySchema.extend({
  status: journalStatusQuerySchema.optional(),
  from: isoDateSchema.optional(),
  fromDate: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  branchId: uuidSchema.optional(),
  sourceModule: z.string().trim().max(32).optional(),
  sourceDocType: z.string().trim().max(64).optional(),
});

export const trialBalanceQuerySchema = z.object({
  from: isoDateSchema.optional(),
  fromDate: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
  branchId: uuidSchema.optional(),
  includeZeroBalances: booleanQuerySchema.default(false),
});

export const generalLedgerQuerySchema = z.object({
  accountId: uuidSchema,
  partnerId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  fromDate: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  toDate: isoDateSchema.optional(),
});

export type UpdateAccountDto = z.infer<typeof updateAccountSchema>;
export type ReverseJournalDto = z.infer<typeof reverseJournalSchema>;
export type ListAccountsQueryDto = z.infer<typeof listAccountsQuerySchema>;
export type ListExchangeRatesQueryDto = z.infer<
  typeof listExchangeRatesQuerySchema
>;
export type ListJournalsQueryDto = z.infer<typeof listJournalsQuerySchema>;
export type TrialBalanceQueryDto = z.infer<typeof trialBalanceQuerySchema>;
export type GeneralLedgerQueryDto = z.infer<typeof generalLedgerQuerySchema>;
