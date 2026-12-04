import { z } from 'zod';
import { currencyCodeSchema, isoDateSchema, uuidSchema, boundedRecord } from './common.dto';

export const createCompanySchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  taxNumber: z.string().trim().max(64).optional(),
  commercialRegNo: z.string().trim().max(64).optional(),
  baseCurrencyCode: currencyCodeSchema.default('SAR'),
  addressEn: z.string().trim().max(500).optional(),
  addressAr: z.string().trim().max(500).optional(),
  phone: z.string().trim().max(64).optional(),
  email: z.string().trim().email().max(160).optional(),
  allowNegativeStock: z.boolean().default(false),
  settings: boundedRecord(z.unknown()).default({}),
});

export const createBranchSchema = z.object({
  companyId: uuidSchema.optional(),
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  isHeadquarters: z.boolean().default(false),
  addressEn: z.string().trim().max(500).optional(),
  addressAr: z.string().trim().max(500).optional(),
  phone: z.string().trim().max(64).optional(),
});

export const createFiscalYearSchema = z
  .object({
    code: z.string().trim().min(2).max(32),
    nameEn: z.string().trim().min(1).max(200),
    nameAr: z.string().trim().min(1).max(200),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    autoGenerateMonthlyPeriods: z.boolean().default(true),
  })
  .refine((data) => data.endDate >= data.startDate, {
    message: 'endDate must be on or after startDate',
    path: ['endDate'],
  });

export const fiscalPeriodStatusSchema = z.enum(['OPEN', 'CLOSED', 'LOCKED']);

export const updateFiscalPeriodStatusSchema = z.object({
  status: fiscalPeriodStatusSchema,
});

export type CreateCompanyDto = z.infer<typeof createCompanySchema>;
export type CreateBranchDto = z.infer<typeof createBranchSchema>;
export type CreateFiscalYearDto = z.infer<typeof createFiscalYearSchema>;
export type UpdateFiscalPeriodStatusDto = z.infer<typeof updateFiscalPeriodStatusSchema>;
