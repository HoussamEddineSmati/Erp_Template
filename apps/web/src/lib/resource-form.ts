import { toDecimal } from '@erp/shared/money';
import { toDateOnly } from './format';

export type ResourceFieldType =
  | 'text'
  | 'email'
  | 'integer'
  | 'decimal'
  | 'date'
  | 'select'
  | 'checkbox'
  | 'textarea';

export interface FieldOption {
  value: string;
  label: string;
}

export interface FieldLookup {
  /** API path (GET) returning an array or a paged `{ items }` result. */
  path: string;
  getLabel: (row: Record<string, unknown>) => string;
  /** Optional filter applied to rows before they become options. */
  filter?: (row: Record<string, unknown>) => boolean;
}

export interface ResourceField {
  key: string;
  label: string;
  type: ResourceFieldType;
  required?: boolean;
  options?: ReadonlyArray<FieldOption>;
  lookup?: FieldLookup;
  /** Only sent when creating. */
  createOnly?: boolean;
  /** Only shown/sent when editing. */
  editOnly?: boolean;
  /** On update an empty value is sent as null instead of being omitted. */
  nullable?: boolean;
  defaultValue?: string | boolean;
  /** Decimal field holding money: non-negative, max 4 decimal places. */
  money?: boolean;
  /** Render the control with dir="ltr" (codes, emails, numbers). */
  ltr?: boolean;
  fullWidth?: boolean;
  /** Text shown under the control. */
  hint?: string;
}

export type ResourceValues = Record<string, string | boolean>;
export type ResourceErrors = Record<string, string>;

export interface ValidationMessages {
  required: string;
  invalidDecimal: string;
  invalidInteger: string;
}

export function extractItems<T>(data: unknown): T[] {
  if (Array.isArray(data)) {
    return data as T[];
  }
  if (data !== null && typeof data === 'object' && 'items' in data) {
    const items = (data as { items: unknown }).items;
    return Array.isArray(items) ? (items as T[]) : [];
  }
  return [];
}

function fieldApplies(field: ResourceField, mode: 'create' | 'update'): boolean {
  if (mode === 'create' && field.editOnly) {
    return false;
  }
  if (mode === 'update' && field.createOnly) {
    return false;
  }
  return true;
}

export function initialValues(
  fields: ReadonlyArray<ResourceField>,
  record?: Record<string, unknown> | null,
): ResourceValues {
  const values: ResourceValues = {};
  for (const field of fields) {
    if (record) {
      const raw = record[field.key];
      if (field.type === 'checkbox') {
        values[field.key] = raw === true;
      } else if (field.type === 'date') {
        values[field.key] = typeof raw === 'string' ? toDateOnly(raw) : '';
      } else if (raw === null || raw === undefined) {
        values[field.key] = '';
      } else {
        values[field.key] = String(raw);
      }
    } else if (field.type === 'checkbox') {
      values[field.key] = field.defaultValue === true;
    } else {
      values[field.key] = typeof field.defaultValue === 'string' ? field.defaultValue : '';
    }
  }
  return values;
}

/** Quantities / rates: signed, up to 6 decimal places. */
export const DECIMAL_PATTERN = /^-?\d{1,15}(\.\d{1,6})?$/;
/** Money amounts: non-negative, up to 4 decimal places. */
export const MONEY_PATTERN = /^\d{1,15}(\.\d{1,4})?$/;
const INTEGER_PATTERN = /^\d{1,9}$/;

export function validateResourceValues(
  fields: ReadonlyArray<ResourceField>,
  values: ResourceValues,
  mode: 'create' | 'update',
  messages: ValidationMessages,
): ResourceErrors {
  const errors: ResourceErrors = {};
  for (const field of fields) {
    if (!fieldApplies(field, mode) || field.type === 'checkbox') {
      continue;
    }
    const raw = values[field.key];
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') {
      if (field.required) {
        errors[field.key] = messages.required;
      }
      continue;
    }
    if (field.type === 'decimal') {
      let valid = (field.money ? MONEY_PATTERN : DECIMAL_PATTERN).test(text);
      if (valid) {
        try {
          toDecimal(text);
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        errors[field.key] = messages.invalidDecimal;
      }
    } else if (field.type === 'integer' && !INTEGER_PATTERN.test(text)) {
      errors[field.key] = messages.invalidInteger;
    }
  }
  return errors;
}

/**
 * Builds a create/update request body from form values. Decimals stay strings
 * (API contract); only `integer` fields become JS numbers, and only via parseInt.
 */
export function buildResourcePayload(
  fields: ReadonlyArray<ResourceField>,
  values: ResourceValues,
  mode: 'create' | 'update',
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    if (!fieldApplies(field, mode)) {
      continue;
    }
    const raw = values[field.key];
    if (field.type === 'checkbox') {
      payload[field.key] = raw === true;
      continue;
    }
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') {
      if (mode === 'update' && field.nullable) {
        payload[field.key] = null;
      } else if (mode === 'create' && field.nullable && field.type === 'select') {
        payload[field.key] = null;
      }
      continue;
    }
    payload[field.key] = field.type === 'integer' ? Number.parseInt(text, 10) : text;
  }
  return payload;
}

/** Case-insensitive client-side filter over the given string keys. */
export function filterRowsBySearch<T extends Record<string, unknown>>(
  rows: ReadonlyArray<T>,
  search: string,
  keys: ReadonlyArray<string>,
): T[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') {
    return [...rows];
  }
  return rows.filter((row) =>
    keys.some((key) => {
      const value = row[key];
      return typeof value === 'string' && value.toLowerCase().includes(needle);
    }),
  );
}
