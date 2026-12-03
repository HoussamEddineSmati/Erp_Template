'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import {
  errorMessageOf,
  isPositiveInteger,
  previewSequenceNumber,
  toArray,
} from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  Field,
  Modal,
  PageFrame,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { BranchOption, DocumentSequenceRow } from '@/features/finance-admin/types';

const PAGE_SIZE = 25;

interface SequenceForm {
  branchId: string;
  docType: string;
  fiscalYear: string;
  prefix: string;
  nextNumber: string;
  padding: string;
}

export default function PlatformSequencesPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<SequenceForm>({
    branchId: '',
    docType: '',
    fiscalYear: '',
    prefix: '',
    nextNumber: '1',
    padding: '5',
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const list = useApiQuery<DocumentSequenceRow[]>('/sequences', L.loadFailed);
  const branchesQuery = useApiQuery<BranchOption[]>('/org/branches', L.loadFailed);
  const branches = toArray<BranchOption>(branchesQuery.data);
  const branchOf = (id: string) => branches.find((b) => b.id === id);
  const canManage = can('sequences:sequence:manage');

  const q = search.trim().toLowerCase();
  const filtered = toArray<DocumentSequenceRow>(list.data).filter(
    (s) => q === '' || s.docType.toLowerCase().includes(q) || s.prefix.toLowerCase().includes(q),
  );
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const closeDialog = useCallback(() => {
    setCreating(false);
    setFormError(null);
  }, []);

  const openCreate = () => {
    setForm({
      branchId: '',
      docType: '',
      fiscalYear: String(new Date().getFullYear()),
      prefix: '',
      nextNumber: '1',
      padding: '5',
    });
    setFormError(null);
    setNotice(null);
    setCreating(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (form.branchId === '' || form.docType.trim().length < 2 || form.prefix.trim() === '') {
      setFormError(L.requiredField);
      return;
    }
    if (
      !/^\d{4}$/.test(form.fiscalYear.trim()) ||
      !isPositiveInteger(form.nextNumber) ||
      !isPositiveInteger(form.padding) ||
      Number.parseInt(form.padding, 10) > 12
    ) {
      setFormError(L.invalidInteger);
      return;
    }
    setSaving(true);
    try {
      await apiPost('/sequences', {
        branchId: form.branchId,
        docType: form.docType.trim().toUpperCase(),
        fiscalYear: Number.parseInt(form.fiscalYear.trim(), 10),
        prefix: form.prefix.trim().toUpperCase(),
        nextNumber: Number.parseInt(form.nextNumber.trim(), 10),
        padding: Number.parseInt(form.padding.trim(), 10),
      });
      closeDialog();
      setNotice(L.saved);
      list.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const previewReady =
    /^\d{4}$/.test(form.fiscalYear.trim()) &&
    isPositiveInteger(form.nextNumber) &&
    isPositiveInteger(form.padding) &&
    form.prefix.trim() !== '';
  const preview = previewReady
    ? previewSequenceNumber(
        form.prefix.trim().toUpperCase(),
        branchOf(form.branchId)?.code ?? '',
        Number.parseInt(form.fiscalYear.trim(), 10),
        Number.parseInt(form.nextNumber.trim(), 10),
        Number.parseInt(form.padding.trim(), 10),
      )
    : '';

  const columns: ReadonlyArray<ErpColumn<DocumentSequenceRow>> = [
    { key: 'doc', header: L.docType, render: (s) => <span className="font-mono text-xs font-semibold">{s.docType}</span> },
    {
      key: 'branch',
      header: L.branch,
      render: (s) => {
        const b = branchOf(s.branchId);
        return b ? pickLocalized(locale, b.nameEn, b.nameAr) : s.branchId.slice(0, 8);
      },
    },
    { key: 'year', header: L.fiscalYear, render: (s) => s.fiscalYear },
    { key: 'prefix', header: L.prefix, render: (s) => <span className="font-mono text-xs">{s.prefix}</span> },
    { key: 'next', header: L.nextNumber, numeric: true, render: (s) => s.nextNumber },
    { key: 'padding', header: L.padding, numeric: true, render: (s) => s.padding },
    {
      key: 'preview',
      header: L.preview,
      render: (s) => (
        <span dir="ltr" className="font-mono text-xs">
          {previewSequenceNumber(s.prefix, branchOf(s.branchId)?.code ?? '', s.fiscalYear, s.nextNumber, s.padding)}
        </span>
      ),
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.sequencesTitle}
      subtitle={L.sequencesSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newSequence}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<DocumentSequenceRow>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={pageRows}
        getRowKey={(s) => s.id}
        loading={list.loading}
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder={L.docType}
        page={page}
        pageSize={PAGE_SIZE}
        totalRows={filtered.length}
        onPageChange={setPage}
        emptyMessage={L.noResults}
      />

      <Modal
        open={creating}
        title={L.newSequence}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="seq-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="seq-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.branch} htmlFor="sq-branch" required error={branchesQuery.error}>
            <select
              id="sq-branch"
              className={inputClass}
              value={form.branchId}
              onChange={(e) => setForm({ ...form, branchId: e.target.value })}
            >
              <option value="">{branchesQuery.loading ? L.loading : L.select}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code ? `${b.code} - ` : ''}
                  {pickLocalized(locale, b.nameEn, b.nameAr)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.docType} htmlFor="sq-doc" required>
            <input
              id="sq-doc"
              dir="ltr"
              className={inputClass}
              value={form.docType}
              maxLength={64}
              onChange={(e) => setForm({ ...form, docType: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={L.fiscalYear} htmlFor="sq-year" required>
            <input
              id="sq-year"
              dir="ltr"
              inputMode="numeric"
              className={inputClass}
              value={form.fiscalYear}
              maxLength={4}
              onChange={(e) => setForm({ ...form, fiscalYear: e.target.value })}
            />
          </Field>
          <Field label={L.prefix} htmlFor="sq-prefix" required>
            <input
              id="sq-prefix"
              dir="ltr"
              className={inputClass}
              value={form.prefix}
              maxLength={32}
              onChange={(e) => setForm({ ...form, prefix: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={L.nextNumber} htmlFor="sq-next" required>
            <input
              id="sq-next"
              dir="ltr"
              inputMode="numeric"
              className={inputClass}
              value={form.nextNumber}
              onChange={(e) => setForm({ ...form, nextNumber: e.target.value })}
            />
          </Field>
          <Field label={L.padding} htmlFor="sq-padding" required>
            <input
              id="sq-padding"
              dir="ltr"
              inputMode="numeric"
              className={inputClass}
              value={form.padding}
              maxLength={2}
              onChange={(e) => setForm({ ...form, padding: e.target.value })}
            />
          </Field>
          {preview ? (
            <p className="text-sm sm:col-span-2">
              <span className="text-erp-muted">{L.preview}: </span>
              <span dir="ltr" className="font-mono font-semibold">
                {preview}
              </span>
            </p>
          ) : null}
        </form>
      </Modal>
    </PageFrame>
  );
}
