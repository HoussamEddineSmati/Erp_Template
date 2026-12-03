'use client';

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, RefreshCw } from 'lucide-react';
import { apiPatch, apiPost } from '@/lib/api-client';
import { buildQuery } from '@/lib/format';
import type { ErpDictionary, Locale } from '@/lib/i18n';
import {
  buildResourcePayload,
  extractItems,
  filterRowsBySearch,
  initialValues,
  validateResourceValues,
  type ResourceErrors,
  type ResourceField,
  type ResourceValues,
} from '@/lib/resource-form';
import { getErrorMessage, useApiQuery } from '@/lib/use-api-query';
import { ErpDataTable, type ErpColumn } from './ErpDataTable';
import {
  ErrorAlert,
  PageHeader,
  SuccessNote,
  primaryButtonClass,
  secondaryButtonClass,
} from './Feedback';
import { Modal } from './Modal';
import { ResourceFormFields, useFieldLookups } from './ResourceFormFields';

export interface ResourceCrudConfig<T extends { id: string }> {
  title: string;
  subtitle?: string;
  /** GET collection path, e.g. `/master-data/items`. */
  listPath: string;
  /** True when the API returns `{ items, total, page, pageSize }`. */
  paged?: boolean;
  pageSize?: number;
  /** Sends `includeInactive=true` and shows a toggle (array endpoints). */
  includeInactiveParam?: boolean;
  extraQuery?: Record<string, string | undefined>;
  searchKeys?: ReadonlyArray<string>;
  columns: ReadonlyArray<ErpColumn<T>>;
  fields: ReadonlyArray<ResourceField>;
  createPath?: string;
  updatePath?: (row: T) => string;
  canCreate: boolean;
  canEdit: boolean;
  detailHref?: (row: T) => string;
  createLabel?: string;
  toolbarExtras?: ReactNode;
}

export interface ResourceCrudPageProps<T extends { id: string }> {
  locale: Locale;
  dict: ErpDictionary;
  config: ResourceCrudConfig<T>;
}

export function ResourceCrudPage<T extends { id: string }>({
  locale,
  dict,
  config,
}: ResourceCrudPageProps<T>) {
  const router = useRouter();
  const pageSize = config.pageSize ?? 25;
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const [editing, setEditing] = useState<{ row: T | null } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const path = useMemo(
    () =>
      `${config.listPath}${buildQuery({
        ...(config.paged ? { page, pageSize, search } : {}),
        ...(config.includeInactiveParam && includeInactive ? { includeInactive: true } : {}),
        ...(config.extraQuery ?? {}),
      })}`,
    [config.listPath, config.paged, config.includeInactiveParam, config.extraQuery, page, pageSize, search, includeInactive],
  );

  const query = useApiQuery<unknown>(path, { fallbackError: dict.pages.loadFailed });

  const rows = useMemo(() => {
    const all = extractItems<T>(query.data);
    if (config.paged) {
      return all;
    }
    return filterRowsBySearch(
      all as unknown as Record<string, unknown>[],
      search,
      config.searchKeys ?? ['code', 'nameEn', 'nameAr'],
    ) as unknown as T[];
  }, [query.data, config.paged, config.searchKeys, search]);

  const totalRows =
    config.paged && query.data !== null && typeof query.data === 'object' && 'total' in query.data
      ? Number((query.data as { total: unknown }).total) || rows.length
      : rows.length;

  const showEditAction = Boolean(config.canEdit && config.updatePath);

  const clientPage = config.paged ? rows : rows.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div>
      <PageHeader
        title={config.title}
        subtitle={config.subtitle}
        actions={
          <>
            {config.toolbarExtras}
            <button
              type="button"
              onClick={() => query.refetch()}
              className={secondaryButtonClass}
              aria-label={dict.pages.refresh}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{dict.pages.refresh}</span>
            </button>
            {config.canCreate && config.createPath ? (
              <button type="button" onClick={() => setEditing({ row: null })} className={primaryButtonClass}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{config.createLabel ?? dict.actions.create}</span>
              </button>
            ) : null}
          </>
        }
      />

      <div className="space-y-4">
        {notice ? <SuccessNote message={notice} /> : null}
        {query.error ? (
          <ErrorAlert message={query.error} dict={dict} onRetry={query.refetch} />
        ) : null}

        <ErpDataTable<T>
          locale={locale}
          dict={dict}
          columns={config.columns}
          rows={clientPage}
          getRowKey={(row) => row.id}
          loading={query.loading}
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          page={page}
          pageSize={pageSize}
          totalRows={totalRows}
          onPageChange={setPage}
          onRowClick={config.detailHref ? (row) => router.push(config.detailHref?.(row) ?? '#') : undefined}
          toolbarActions={
            config.includeInactiveParam ? (
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={includeInactive}
                  onChange={(e) => {
                    setIncludeInactive(e.target.checked);
                    setPage(1);
                  }}
                  className="h-4 w-4 rounded border-erp-border text-erp-primary"
                />
                {dict.pages.showInactive}
              </label>
            ) : undefined
          }
          rowActions={
            showEditAction
              ? (row) => (
                  <button
                    type="button"
                    onClick={() => setEditing({ row })}
                    aria-label={dict.actions.edit}
                    title={dict.actions.edit}
                    className="rounded-md p-1.5 text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </button>
                )
              : undefined
          }
        />
      </div>

      {editing ? (
        <ResourceFormModal<T>
          locale={locale}
          dict={dict}
          config={config}
          row={editing.row}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            setNotice(dict.pages.saved);
            query.refetch();
          }}
        />
      ) : null}
    </div>
  );
}

function ResourceFormModal<T extends { id: string }>({
  locale,
  dict,
  config,
  row,
  onClose,
  onSaved,
}: {
  locale: Locale;
  dict: ErpDictionary;
  config: ResourceCrudConfig<T>;
  row: T | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const mode = row ? 'update' : 'create';
  const [values, setValues] = useState<ResourceValues>(() =>
    initialValues(config.fields, row as unknown as Record<string, unknown> | null),
  );
  const [errors, setErrors] = useState<ResourceErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { options } = useFieldLookups(config.fields);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSubmitError(null);
    const found = validateResourceValues(config.fields, values, mode, {
      required: dict.validation.required,
      invalidDecimal: dict.validation.invalidDecimal,
      invalidInteger: dict.validation.invalidDecimal,
    });
    setErrors(found);
    if (Object.keys(found).length > 0) {
      return;
    }
    const payload = buildResourcePayload(config.fields, values, mode);
    setSaving(true);
    try {
      if (row && config.updatePath) {
        await apiPatch(config.updatePath(row), payload);
      } else if (config.createPath) {
        await apiPost(config.createPath, payload);
      }
      onSaved();
    } catch (err) {
      setSubmitError(getErrorMessage(err, dict.pages.saveFailed));
      setSaving(false);
    }
  };

  return (
    <Modal
      locale={locale}
      dict={dict}
      title={row ? dict.pages.editRecord : (config.createLabel ?? dict.actions.create)}
      onClose={onClose}
      wide
    >
      <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
        {submitError ? <ErrorAlert message={submitError} dict={dict} /> : null}
        <ResourceFormFields
          locale={locale}
          dict={dict}
          fields={config.fields}
          values={values}
          errors={errors}
          lookups={options}
          mode={mode}
          disabled={saving}
          onChange={(key, value) => setValues((prev) => ({ ...prev, [key]: value }))}
        />
        <div className="flex items-center justify-end gap-2 border-t border-erp-border pt-4">
          <button type="button" onClick={onClose} className={secondaryButtonClass} disabled={saving}>
            {dict.actions.cancel}
          </button>
          <button type="submit" className={primaryButtonClass} disabled={saving}>
            {dict.actions.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
