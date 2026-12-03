import { z } from 'zod';
import { toDecimal } from '../money';

export const uuidSchema = z.string().uuid();

export const decimalStringSchema = z
  .string()
  .regex(
    /^-?\d{1,13}(\.\d{1,6})?$/,
    'Must be a decimal string with up to 13 integer digits and 6 decimal places',
  );

export const moneyStringSchema = z
  .string()
  .regex(
    /^-?\d{1,15}(\.\d{1,4})?$/,
    'Must be a monetary decimal string with up to 15 integer digits and 4 decimal places',
  );

export const nonNegativeDecimalSchema = z
  .string()
  .regex(
    /^\d{1,13}(\.\d{1,6})?$/,
    'Must be a non-negative decimal string with up to 13 integer digits and 6 decimal places',
  );

export const positiveDecimalSchema = nonNegativeDecimalSchema.refine(
  (val) => {
    try {
      return toDecimal(val).gt(0);
    } catch {
      return false;
    }
  },
  'Must be greater than zero',
);

export const nonNegativeMoneySchema = z
  .string()
  .regex(
    /^\d{1,15}(\.\d{1,4})?$/,
    'Must be a non-negative monetary string with up to 15 integer digits and 4 decimal places',
  );

function isValidCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be an ISO date in YYYY-MM-DD format')
  .refine(isValidCalendarDate, 'Must be a valid calendar date');

export const currencyCodeSchema = z
  .string()
  .trim()
  .length(3, 'Currency code must be 3 characters')
  .transform((s) => s.toUpperCase());

export const localeSchema = z.enum(['en', 'ar']);

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(120).optional(),
});

export const customDataSchema = z.record(z.unknown()).default({});

export type PaginationQueryDto = z.infer<typeof paginationQuerySchema>;
