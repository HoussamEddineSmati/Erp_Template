'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPatch, apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import {
  CUSTOM_FIELD_ENTITY_TYPES,
  customFieldEntityLabel,
  errorMessageOf,
  isSnakeCaseKey,
  parseOptionList,
  toArray,
  withQuery,
} from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  Field,
  Modal,
  PageFrame,
  Pill,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { CustomFieldDefinitionRow, CustomFieldKind } from '@/features/finance-admin/types';

const KINDS: CustomFieldKind[] = ['TEXT', 'NUMBER', 'DECIMAL', 'DATE', 'BOOLEAN', 'SELECT'];

interface FieldForm {
  entityType: string;
  fieldKey: string;
  fieldType: CustomFieldKind;
  labelEn: string;
  labelAr: string;
  isRequired: boolean;
  sortOrder: string;
  optionsText: string;
  isActive: boolean;
}

const EMPTY_FORM: FieldForm = {
  entityType: '',
  fieldKey: '',
  fieldType: 'TEXT',
  labelEn: '',
  labelAr: '',
  isRequired: false,
  sortOrder: '0',
  optionsText: '',
  isActive: true,
};

function optionsOf(row: CustomFieldDefinitionRow): string[] {
  const raw = row.validationRules?.options;
  return Array.isArray(raw) ? raw.filter((o): o is string => typeof o === 'string') : [];
}

export default function PlatformCustomFieldsPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const [entityFilter, setEntityFilter] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [editing, setEditing] = useState<CustomFieldDefinitionRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<FieldForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useApiQuery<CustomFieldDefinitionRow[]>(
    withQuery('/custom-fields', { entityType: entityFilter, includeInactive }),
    L.loadFailed,
  );
  const rows = toArray<CustomFieldDefinitionRow>(list.data);
  const canManage = can('custom_fields:definition:manage');
  const dialogOpen = creating || editing !== null;

  const kindLabels: Record<CustomFieldKind, string> = {
    TEXT: L.kindText,
    NUMBER: L.kindNumber,
    DECIMAL: L.kindDecimal,
    DATE: L.kindDate,
    BOOLEAN: L.kindBoolean,
    SELECT: L.kindSelect,
  };

  const closeDialog = useCallback(() => {
    setCreating(false);
    setEditing(null);
    setFormError(null);
  }, []);

  const openCreate = () => {
    setForm({ ...EMPTY_FORM, entityType: entityFilter });
    setFormError(null);
    setNotice(null);
    setEditing(null);
    setCreating(true);
  };

  const openEdit = (row: CustomFieldDefinitionRow) => {
    if (!canManage) {
      return;
    }
    setForm({
      entityType: row.entityType,
      fieldKey: row.fieldKey,
      fieldType: row.fieldType,
      labelEn: row.labelEn,
      labelAr: row.labelAr,
      isRequired: row.isRequired,
      sortOrder: String(row.sortOrder),
      optionsText: optionsOf(row).join('\n'),
      isActive: row.isActive,
    });
    setFormError(null);
    setNotice(null);
    setCreating(false);
    setEditing(row);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const options = parseOptionList(form.optionsText);
    if (
      form.labelEn.trim() === '' ||
      form.labelAr.trim() === '' ||
      (!editing && form.entityType.trim() === '')
    ) {
      setFormError(L.requiredField);
      return;
    }
    if (!editing && !isSnakeCaseKey(form.fieldKey)) {
      setFormError(L.invalidFieldKey);
      return;
    }
    if (!/^\d{1,6}$/.test(form.sortOrder.trim())) {
      setFormError(L.invalidInteger);
      return;
    }
    if (form.fieldType === 'SELECT' && options.length === 0) {
      setFormError(L.optionsRequired);
      return;
    }
    const sortOrder = Number.parseInt(form.sortOrder.trim(), 10);
    setSaving(true);
    try {
      if (editing) {
        await apiPatch(`/custom-fields/${editing.id}`, {
          labelEn: form.labelEn.trim(),
          labelAr: form.labelAr.trim(),
          isRequired: form.isRequired,
          sortOrder,
          isActive: form.isActive,
          ...(editing.fieldType === 'SELECT' ? { options } : {}),
        });
      } else {
        await apiPost('/custom-fields', {
          entityType: form.entityType.trim(),
          fieldKey: form.fieldKey.trim(),
          fieldType: form.fieldType,
          labelEn: form.labelEn.trim(),
          labelAr: form.labelAr.trim(),
          isRequired: form.isRequired,
          sortOrder,
          ...(form.fieldType === 'SELECT' ? { options } : {}),
        });
      }
      closeDialog();
      setNotice(L.saved);
      list.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const columns: ReadonlyArray<ErpColumn<CustomFieldDefinitionRow>> = [
    { key: 'entity', header: L.entityType, render: (r) => customFieldEntityLabel(r.entityType, locale) },
    {
      key: 'key',
      header: L.fieldKey,
      render: (r) => (
        <span dir="ltr" className="font-mono text-xs font-semibold">
          {r.fieldKey}
        </span>
      ),
    },
    { key: 'label', header: L.name, render: (r) => pickLocalized(locale, r.labelEn, r.labelAr) },
    { key: 'type', header: L.fieldType, render: (r) => kindLabels[r.fieldType] ?? r.fieldType },
    { key: 'required', header: L.isRequired, render: (r) => (r.isRequired ? L.yes : L.no) },
    { key: 'sort', header: L.sortOrder, numeric: true, render: (r) => r.sortOrder },
    {
      key: 'active',
      header: L.status,
      render: (r) => <Pill tone={r.isActive ? 'green' : 'slate'}>{r.isActive ? L.active : L.inactive}</Pill>,
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.customFieldsTitle}
      subtitle={L.customFieldsSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newCustomField}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<CustomFieldDefinitionRow>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        loading={list.loading}
        toolbarActions={
          <>
          <select
            aria-label={L.entityType}
            className={inputClass}
            value={entityFilter}
            onChange={(e) => setEntityFilter(e.target.value)}
          >
            <option value="">{L.allEntityTypes}</option>
            {CUSTOM_FIELD_ENTITY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t[locale]}
              </option>
            ))}
          </select>
          <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
              className="h-4 w-4 rounded border-erp-border"
            />
            {L.includeInactive}
          </label>
          </>
        }
        onRowClick={canManage ? openEdit : undefined}
        pageSize={Math.max(rows.length, 1)}
        emptyMessage={L.noResults}
      />

      <Modal
        open={dialogOpen}
        title={editing ? L.editCustomField : L.newCustomField}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="cf-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="cf-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.entityType} htmlFor="cf-entity" required>
            <select
              id="cf-entity"
              className={inputClass}
              value={form.entityType}
              disabled={editing !== null}
              onChange={(e) => setForm({ ...form, entityType: e.target.value })}
            >
              <option value="">{L.select}</option>
              {CUSTOM_FIELD_ENTITY_TYPES.some((t) => t.value === form.entityType) || form.entityType === '' ? null : (
                <option value={form.entityType}>{form.entityType}</option>
              )}
              {CUSTOM_FIELD_ENTITY_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t[locale]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.fieldKey} htmlFor="cf-key" required hint={L.fieldKeyHint}>
            <input
              id="cf-key"
              dir="ltr"
              className={inputClass}
              value={form.fieldKey}
              disabled={editing !== null}
              maxLength={63}
              onChange={(e) => setForm({ ...form, fieldKey: e.target.value })}
            />
          </Field>
          <Field label={L.fieldType} htmlFor="cf-type" required>
            <select
              id="cf-type"
              className={inputClass}
              value={form.fieldType}
              disabled={editing !== null}
              onChange={(e) => setForm({ ...form, fieldType: e.target.value as CustomFieldKind })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {kindLabels[k]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.sortOrder} htmlFor="cf-sort">
            <input
              id="cf-sort"
              dir="ltr"
              inputMode="numeric"
              className={inputClass}
              value={form.sortOrder}
              onChange={(e) => setForm({ ...form, sortOrder: e.target.value })}
            />
          </Field>
          <Field label={L.labelEn} htmlFor="cf-label-en" required>
            <input
              id="cf-label-en"
              className={inputClass}
              value={form.labelEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, labelEn: e.target.value })}
            />
          </Field>
          <Field label={L.labelAr} htmlFor="cf-label-ar" required>
            <input
              id="cf-label-ar"
              dir="rtl"
              className={inputClass}
              value={form.labelAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, labelAr: e.target.value })}
            />
          </Field>
          {form.fieldType === 'SELECT' ? (
            <Field label={L.optionsList} htmlFor="cf-options" required className="sm:col-span-2">
              <textarea
                id="cf-options"
                rows={3}
                className={inputClass}
                value={form.optionsText}
                onChange={(e) => setForm({ ...form, optionsText: e.target.value })}
              />
            </Field>
          ) : null}
          <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
            <input
              type="checkbox"
              checked={form.isRequired}
              onChange={(e) => setForm({ ...form, isRequired: e.target.checked })}
              className="h-4 w-4 rounded border-erp-border"
            />
            {L.isRequired}
          </label>
          {editing ? (
            <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                className="h-4 w-4 rounded border-erp-border"
              />
              {L.active}
            </label>
          ) : null}
        </form>
      </Modal>
    </PageFrame>
  );
}
