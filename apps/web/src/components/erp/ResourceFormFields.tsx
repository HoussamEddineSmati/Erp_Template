'use client';

import { useEffect, useMemo, useState } from 'react';
import { apiGet } from '@/lib/api-client';
import {
  extractItems,
  type FieldOption,
  type ResourceErrors,
  type ResourceField,
  type ResourceValues,
} from '@/lib/resource-form';
import { getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';
import { inputClass } from './Feedback';

export type LookupMap = Record<string, FieldOption[]>;

/** Loads dropdown options for every field that declares a `lookup` (deduped by path). */
export function useFieldLookups(fields: ReadonlyArray<ResourceField>): {
  options: LookupMap;
  loading: boolean;
} {
  const [options, setOptions] = useState<LookupMap>({});
  const [loading, setLoading] = useState(false);

  const lookupKey = useMemo(
    () =>
      fields
        .filter((f) => f.lookup)
        .map((f) => `${f.key}=${f.lookup?.path ?? ''}`)
        .join('|'),
    [fields],
  );

  useEffect(() => {
    const lookups = fields.filter((f) => f.lookup);
    if (lookups.length === 0) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    const paths = Array.from(new Set(lookups.map((f) => f.lookup?.path ?? '')));
    Promise.all(
      paths.map((path) =>
        apiGet<unknown>(path)
          .then((data) => [path, extractItems<Record<string, unknown>>(data)] as const)
          .catch(() => [path, [] as Record<string, unknown>[]] as const),
      ),
    ).then((entries) => {
      if (cancelled) {
        return;
      }
      const byPath = new Map(entries);
      const next: LookupMap = {};
      for (const field of lookups) {
        const lookup = field.lookup;
        if (!lookup) {
          continue;
        }
        const rows = byPath.get(lookup.path) ?? [];
        next[field.key] = rows
          .filter((row) => (lookup.filter ? lookup.filter(row) : true))
          .map((row) => ({ value: String(row.id ?? ''), label: lookup.getLabel(row) }));
      }
      setOptions(next);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookupKey]);

  return { options, loading };
}

export interface ResourceFormFieldsProps {
  locale: Locale;
  dict: ErpDictionary;
  fields: ReadonlyArray<ResourceField>;
  values: ResourceValues;
  errors: ResourceErrors;
  onChange: (key: string, value: string | boolean) => void;
  lookups: LookupMap;
  mode: 'create' | 'update';
  idPrefix?: string;
  disabled?: boolean;
}

export function ResourceFormFields({
  locale,
  dict,
  fields,
  values,
  errors,
  onChange,
  lookups,
  mode,
  idPrefix = 'rf',
  disabled = false,
}: ResourceFormFieldsProps) {
  const dir = getDirection(locale);
  const visible = fields.filter((f) =>
    mode === 'create' ? !f.editOnly : !f.createOnly,
  );

  return (
    <div dir={dir} className="grid gap-4 sm:grid-cols-2">
      {visible.map((field) => {
        const id = `${idPrefix}-${field.key}`;
        const error = errors[field.key];
        const describedBy = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;
        const raw = values[field.key];
        const textValue = typeof raw === 'string' ? raw : '';
        const wrapperClass = field.fullWidth || field.type === 'textarea' ? 'sm:col-span-2' : '';
        const controlDir = field.ltr ? 'ltr' : undefined;
        const alignClass = field.ltr ? 'text-start' : '';

        if (field.type === 'checkbox') {
          return (
            <div key={field.key} className={`flex items-center ${wrapperClass}`}>
              <label
                htmlFor={id}
                className="inline-flex cursor-pointer items-center gap-2.5 text-sm font-medium text-erp-ink"
              >
                <input
                  id={id}
                  type="checkbox"
                  checked={raw === true}
                  disabled={disabled}
                  onChange={(e) => onChange(field.key, e.target.checked)}
                  className="h-4 w-4 rounded border-erp-border text-erp-primary focus-visible:ring-2 focus-visible:ring-erp-primary"
                />
                <span>{field.label}</span>
              </label>
            </div>
          );
        }

        const selectOptions = field.options ?? lookups[field.key] ?? [];

        return (
          <div key={field.key} className={wrapperClass}>
            <label htmlFor={id} className="block text-sm font-medium text-slate-700">
              {field.label}
              {field.required ? (
                <span className="ms-0.5 text-rose-600" aria-hidden="true">
                  *
                </span>
              ) : null}
            </label>
            <div className="mt-1">
              {field.type === 'select' ? (
                <select
                  id={id}
                  value={textValue}
                  disabled={disabled}
                  required={field.required}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                  onChange={(e) => onChange(field.key, e.target.value)}
                  className={inputClass}
                >
                  <option value="">{dict.pages.select}</option>
                  {selectOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : field.type === 'textarea' ? (
                <textarea
                  id={id}
                  rows={3}
                  value={textValue}
                  disabled={disabled}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                  onChange={(e) => onChange(field.key, e.target.value)}
                  className={inputClass}
                />
              ) : (
                <input
                  id={id}
                  type={
                    field.type === 'email'
                      ? 'email'
                      : field.type === 'date'
                        ? 'date'
                        : 'text'
                  }
                  inputMode={
                    field.type === 'decimal'
                      ? 'decimal'
                      : field.type === 'integer'
                        ? 'numeric'
                        : undefined
                  }
                  dir={field.type === 'decimal' || field.type === 'integer' || field.type === 'date' ? 'ltr' : controlDir}
                  value={textValue}
                  disabled={disabled}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy}
                  onChange={(e) => onChange(field.key, e.target.value)}
                  className={`${inputClass} ${alignClass}`}
                />
              )}
            </div>
            {error ? (
              <p id={`${id}-error`} className="mt-1 text-xs text-rose-700">
                {error}
              </p>
            ) : field.hint ? (
              <p id={`${id}-hint`} className="mt-1 text-xs text-erp-muted">
                {field.hint}
              </p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
