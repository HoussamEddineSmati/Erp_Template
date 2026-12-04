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

/**
 * Upper bounds for client-controlled collections. Unbounded arrays/records let a single request
 * make the validator (and downstream posting loops) do unbounded work (zod GHSA-mrhx-c7xc-m3w5).
 */
export const MAX_DOCUMENT_LINES = 500;
export const MAX_RECORD_KEYS = 200;
export const MAX_ID_LIST_ITEMS = 500;
export const MAX_WORKFLOW_STEPS = 50;
export const MAX_PRICE_LIST_ITEMS = 5000;

/** `z.record` with a maximum number of keys (zod 3 records have no `.max()`). */
export function boundedRecord<V extends z.ZodTypeAny>(
  valueSchema: V,
  maxKeys: number = MAX_RECORD_KEYS,
) {
  return z
    .record(valueSchema)
    .refine((rec) => Object.keys(rec).length <= maxKeys, {
      message: `Must contain at most ${maxKeys} keys`,
    });
}

export const customDataSchema = boundedRecord(z.unknown()).default({});

export type PaginationQueryDto = z.infer<typeof paginationQuerySchema>;
