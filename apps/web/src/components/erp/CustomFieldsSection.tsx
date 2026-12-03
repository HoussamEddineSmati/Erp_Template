'use client';

import {
  getDirection,
  pickLocalized,
  type ErpDictionary,
  type Locale,
} from '@/lib/i18n';

export type CustomFieldType =
  | 'TEXT'
  | 'NUMBER'
  | 'DECIMAL'
  | 'DATE'
  | 'BOOLEAN'
  | 'SELECT';

export interface CustomFieldDefinitionItem {
  id: string;
  fieldKey: string;
  fieldType: CustomFieldType | Lowercase<CustomFieldType> | string;
  labelEn: string;
  labelAr: string;
  isRequired: boolean;
  validationRules?: {
    options?: string[];
    min?: number;
    max?: number;
    pattern?: string;
    [key: string]: unknown;
  };
  options?: string[];
  sortOrder: number;
  isActive?: boolean;
}

export interface CustomFieldsSectionProps {
  locale: Locale;
  dict: ErpDictionary;
  definitions: ReadonlyArray<CustomFieldDefinitionItem>;
  value: Record<string, unknown>;
  onChange: (nextValue: Record<string, unknown>) => void;
  errors?: Record<string, string>;
  readOnly?: boolean;
}

export function normalizeCustomFieldType(rawType: string): CustomFieldType {
  const upper = rawType.trim().toUpperCase();
  switch (upper) {
    case 'NUMBER':
    case 'DECIMAL':
    case 'DATE':
    case 'BOOLEAN':
    case 'SELECT':
      return upper;
    default:
      return 'TEXT';
  }
}

export function resolveCustomFieldOptions(def: CustomFieldDefinitionItem): string[] {
  if (Array.isArray(def.validationRules?.options)) {
    return def.validationRules.options.map(String);
  }
  if (Array.isArray(def.options)) {
    return def.options.map(String);
  }
  return [];
}

export function CustomFieldsSection({
  locale,
  dict,
  definitions,
  value,
  onChange,
  errors,
  readOnly = false,
}: CustomFieldsSectionProps) {
  const dir = getDirection(locale);
  const activeDefs = definitions
    .filter((def) => def.isActive !== false)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder);

  if (activeDefs.length === 0) {
    return null;
  }

  const updateField = (fieldKey: string, nextVal: unknown) => {
    onChange({
      ...value,
      [fieldKey]: nextVal,
    });
  };

  return (
    <section
      dir={dir}
      className="rounded-xl border border-erp-border bg-erp-surface p-5 shadow-sm"
    >
      <h2 className="text-sm font-semibold text-erp-ink">
        {dict.common.customFields}
      </h2>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        {activeDefs.map((def) => {
          const fieldType = normalizeCustomFieldType(def.fieldType);
          const label = pickLocalized(locale, def.labelEn, def.labelAr);
          const fieldError = errors?.[def.fieldKey];
          const inputId = `cf-${def.fieldKey}`;
          const rawValue = value[def.fieldKey];

          if (fieldType === 'BOOLEAN') {
            return (
              <div key={def.id} className="flex flex-col justify-center">
                <label
                  htmlFor={inputId}
                  className="inline-flex cursor-pointer items-center gap-2.5 text-sm font-medium text-erp-ink"
                >
                  <input
                    id={inputId}
                    name={def.fieldKey}
                    type="checkbox"
                    disabled={readOnly}
                    checked={Boolean(rawValue)}
                    onChange={(e) => updateField(def.fieldKey, e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-erp-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                  />
                  <span>
                    {label}
                    {def.isRequired ? (
                      <span className="ms-1 text-rose-600" aria-hidden="true">
                        *
                      </span>
                    ) : null}
                  </span>
                </label>
                {fieldError ? (
                  <p className="mt-1 text-xs text-rose-600" role="alert">
                    {fieldError}
                  </p>
                ) : null}
              </div>
            );
          }

          if (fieldType === 'SELECT') {
            const options = resolveCustomFieldOptions(def);
            return (
              <div key={def.id}>
                <label
                  htmlFor={inputId}
                  className="block text-xs font-semibold text-slate-700 text-start"
                >
                  {label}
                  {def.isRequired ? (
                    <span className="ms-1 text-rose-600" aria-hidden="true">
                      *
                    </span>
                  ) : null}
                </label>
                <select
                  id={inputId}
                  name={def.fieldKey}
                  disabled={readOnly}
                  required={def.isRequired}
                  aria-invalid={Boolean(fieldError)}
                  value={typeof rawValue === 'string' ? rawValue : ''}
                  onChange={(e) => updateField(def.fieldKey, e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                >
                  <option value="">{label}…</option>
                  {options.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
                {fieldError ? (
                  <p className="mt-1 text-xs text-rose-600" role="alert">
                    {fieldError}
                  </p>
                ) : null}
              </div>
            );
          }

          const inputType =
            fieldType === 'DATE'
              ? 'date'
              : fieldType === 'NUMBER'
                ? 'number'
                : 'text';
          const inputMode =
            fieldType === 'DECIMAL' || fieldType === 'NUMBER'
              ? 'decimal'
              : undefined;

          return (
            <div key={def.id}>
              <label
                htmlFor={inputId}
                className="block text-xs font-semibold text-slate-700 text-start"
              >
                {label}
                {def.isRequired ? (
                  <span className="ms-1 text-rose-600" aria-hidden="true">
                    *
                  </span>
                ) : null}
              </label>
              <input
                id={inputId}
                name={def.fieldKey}
                type={inputType}
                inputMode={inputMode}
                disabled={readOnly}
                required={def.isRequired}
                autoComplete="off"
                aria-invalid={Boolean(fieldError)}
                value={
                  rawValue === undefined || rawValue === null
                    ? ''
                    : String(rawValue)
                }
                onChange={(e) => {
                  const str = e.target.value;
                  if (fieldType === 'NUMBER') {
                    updateField(def.fieldKey, str === '' ? '' : Number(str));
                  } else {
                    updateField(def.fieldKey, str);
                  }
                }}
                className={`mt-1.5 w-full rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary ${
                  fieldType === 'DECIMAL' || fieldType === 'NUMBER'
                    ? 'font-mono tabular-nums'
                    : ''
                }`}
              />
              {fieldError ? (
                <p className="mt-1 text-xs text-rose-600" role="alert">
                  {fieldError}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
