import { z } from 'zod';
import { toDecimal } from '../money';
import {
  currencyCodeSchema,
  customDataSchema,
  isoDateSchema,
  nonNegativeDecimalSchema,
  nonNegativeMoneySchema,
  positiveDecimalSchema,
  uuidSchema,
  MAX_DOCUMENT_LINES,
} from './common.dto';

export const accountTypeSchema = z.enum([
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'REVENUE',
  'EXPENSE',
]);

export const normalBalanceSchema = z.enum(['DEBIT', 'CREDIT']);

export const createAccountSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  accountType: accountTypeSchema,
  subType: z.string().trim().max(32).optional(),
  parentId: uuidSchema.nullable().optional(),
  isGroup: z.boolean().default(false),
  requiresPartner: z.boolean().default(false),
  normalBalance: normalBalanceSchema,
  currencyCode: currencyCodeSchema.nullable().optional(),
});

export const journalLineInputSchema = z
  .object({
    accountId: uuidSchema,
    partnerId: uuidSchema.nullable().optional(),
    costCenterCode: z.string().trim().max(32).optional(),
    description: z.string().trim().max(500).optional(),
    currencyCode: currencyCodeSchema.default('SAR'),
    exchangeRate: positiveDecimalSchema.default('1.000000'),
    debit: nonNegativeMoneySchema.default('0.0000'),
    credit: nonNegativeMoneySchema.default('0.0000'),
  })
  .refine(
    (line) => {
      try {
        const d = toDecimal(line.debit);
        const c = toDecimal(line.credit);
        const dPos = d.gt(0);
        const cPos = c.gt(0);
        return !(dPos && cPos) && (dPos || cPos);
      } catch {
        return false;
      }
    },
    'Each journal line must have either a positive debit or a positive credit, not both',
  );

export const createJournalEntrySchema = z.object({
  branchId: uuidSchema.optional(),
  postingDate: isoDateSchema,
  sourceModule: z.string().trim().min(1).max(32).default('ACCOUNTING'),
  sourceDocType: z.string().trim().min(1).max(64).default('MANUAL_JOURNAL'),
  sourceDocId: uuidSchema.optional(),
  sourceDocNumber: z.string().trim().max(64).optional(),
  memo: z.string().trim().max(1000).optional(),
  customData: customDataSchema,
  lines: z.array(journalLineInputSchema).min(2).max(MAX_DOCUMENT_LINES),
});

export const createTaxRateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  rate: nonNegativeDecimalSchema,
  outputAccountId: uuidSchema,
  inputAccountId: uuidSchema,
  isDefault: z.boolean().default(false),
});

export const createExchangeRateSchema = z
  .object({
    fromCurrency: currencyCodeSchema,
    toCurrency: currencyCodeSchema,
    rate: positiveDecimalSchema,
    effectiveDate: isoDateSchema,
  })
  .refine((data) => data.fromCurrency !== data.toCurrency, {
    message: 'fromCurrency and toCurrency must differ',
    path: ['toCurrency'],
  });

export type CreateAccountDto = z.infer<typeof createAccountSchema>;
export type JournalLineInputDto = z.infer<typeof journalLineInputSchema>;
export type CreateJournalEntryDto = z.infer<typeof createJournalEntrySchema>;
export type CreateTaxRateDto = z.infer<typeof createTaxRateSchema>;
export type CreateExchangeRateDto = z.infer<typeof createExchangeRateSchema>;
