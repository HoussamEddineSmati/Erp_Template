'use client';

import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPatch, apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import {
  descendantIdsOf,
  errorMessageOf,
  filterAccountRows,
  flattenAccountTree,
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
import type {
  AccountType,
  FlatAccountRow,
  LedgerAccountNode,
  NormalBalance,
} from '@/features/finance-admin/types';

const ACCOUNT_TYPES: AccountType[] = ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'];

interface AccountForm {
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: AccountType;
  subType: string;
  parentId: string;
  isGroup: boolean;
  requiresPartner: boolean;
  normalBalance: NormalBalance;
  currencyCode: string;
  isActive: boolean;
}

const EMPTY_FORM: AccountForm = {
  code: '',
  nameEn: '',
  nameAr: '',
  accountType: 'ASSET',
  subType: '',
  parentId: '',
  isGroup: false,
  requiresPartner: false,
  normalBalance: 'DEBIT',
  currencyCode: '',
  isActive: true,
};

function defaultNormalBalance(type: AccountType): NormalBalance {
  return type === 'ASSET' || type === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
}

export default function ChartOfAccountsPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const [includeInactive, setIncludeInactive] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<FlatAccountRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<AccountForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const tree = useApiQuery<LedgerAccountNode[]>(
    withQuery('/accounting/accounts/tree', { includeInactive }),
    L.loadFailed,
  );

  const rows = useMemo(() => flattenAccountTree(toArray<LedgerAccountNode>(tree.data)), [tree.data]);
  const visibleRows = useMemo(() => filterAccountRows(rows, search), [rows, search]);
  const canManage = can('accounting:coa:manage');
  const dialogOpen = creating || editing !== null;

  const typeLabels: Record<AccountType, string> = {
    ASSET: L.typeAsset,
    LIABILITY: L.typeLiability,
    EQUITY: L.typeEquity,
    REVENUE: L.typeRevenue,
    EXPENSE: L.typeExpense,
  };

  const parentOptions = useMemo(() => {
    const blocked = editing ? descendantIdsOf(rows, editing.account.id) : new Set<string>();
    return rows.filter(
      (r) => r.account.isGroup && r.account.id !== editing?.account.id && !blocked.has(r.account.id),
    );
  }, [rows, editing]);

  const closeDialog = useCallback(() => {
    setCreating(false);
    setEditing(null);
    setFormError(null);
  }, []);

  const openCreate = (parentId = '') => {
    setForm({ ...EMPTY_FORM, parentId });
    setFormError(null);
    setNotice(null);
    setEditing(null);
    setCreating(true);
  };

  const openEdit = (row: FlatAccountRow) => {
    if (!canManage) {
      return;
    }
    const a = row.account;
    setForm({
      code: a.code,
      nameEn: a.nameEn,
      nameAr: a.nameAr,
      accountType: a.accountType,
      subType: a.subType ?? '',
      parentId: a.parentId ?? '',
      isGroup: a.isGroup,
      requiresPartner: a.requiresPartner,
      normalBalance: a.normalBalance,
      currencyCode: a.currencyCode ?? '',
      isActive: a.isActive,
    });
    setFormError(null);
    setNotice(null);
    setCreating(false);
    setEditing(row);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const currency = form.currencyCode.trim().toUpperCase();
    if (
      form.code.trim() === '' ||
      form.nameEn.trim() === '' ||
      form.nameAr.trim() === '' ||
      (currency !== '' && !/^[A-Z]{3}$/.test(currency))
    ) {
      setFormError(L.requiredField);
      return;
    }
    setSaving(true);
    try {
      if (editing) {
        await apiPatch(`/accounting/accounts/${editing.account.id}`, {
          code: form.code.trim(),
          nameEn: form.nameEn.trim(),
          nameAr: form.nameAr.trim(),
          accountType: form.accountType,
          subType: form.subType.trim() === '' ? null : form.subType.trim(),
          parentId: form.parentId === '' ? null : form.parentId,
          isGroup: form.isGroup,
          requiresPartner: form.requiresPartner,
          normalBalance: form.normalBalance,
          currencyCode: currency === '' ? null : currency,
          isActive: form.isActive,
        });
      } else {
        await apiPost('/accounting/accounts', {
          code: form.code.trim(),
          nameEn: form.nameEn.trim(),
          nameAr: form.nameAr.trim(),
          accountType: form.accountType,
          subType: form.subType.trim() === '' ? undefined : form.subType.trim(),
          parentId: form.parentId === '' ? null : form.parentId,
          isGroup: form.isGroup,
          requiresPartner: form.requiresPartner,
          normalBalance: form.normalBalance,
          currencyCode: currency === '' ? null : currency,
        });
      }
      closeDialog();
      setNotice(L.saved);
      tree.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const searching = search.trim() !== '';

  const columns: ReadonlyArray<ErpColumn<FlatAccountRow>> = [
    {
      key: 'code',
      header: L.code,
      render: (r) => (
        <span
          className={`font-mono text-xs ${r.account.isGroup ? 'font-bold' : 'font-medium'}`}
          style={{ paddingInlineStart: searching ? 0 : `${r.depth * 20}px` }}
        >
          {r.account.code}
        </span>
      ),
    },
    {
      key: 'name',
      header: L.name,
      render: (r) => (
        <span className={r.account.isGroup ? 'font-semibold' : undefined}>
          {pickLocalized(locale, r.account.nameEn, r.account.nameAr)}
        </span>
      ),
    },
    { key: 'type', header: L.type, render: (r) => typeLabels[r.account.accountType] },
    {
      key: 'normal',
      header: L.normalBalance,
      render: (r) => (r.account.normalBalance === 'DEBIT' ? L.normalDebit : L.normalCredit),
    },
    {
      key: 'kind',
      header: L.isGroup,
      render: (r) => <Pill tone={r.account.isGroup ? 'blue' : 'slate'}>{r.account.isGroup ? L.group : L.posting}</Pill>,
    },
    {
      key: 'active',
      header: L.status,
      render: (r) => (
        <Pill tone={r.account.isActive ? 'green' : 'slate'}>
          {r.account.isActive ? L.active : L.inactive}
        </Pill>
      ),
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.coaTitle}
      subtitle={L.coaSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={() => openCreate()} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newAccountGl}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={tree.error} onRetry={tree.reload} retryLabel={L.retry} />

      <ErpDataTable<FlatAccountRow>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={visibleRows}
        getRowKey={(r) => r.account.id}
        loading={tree.loading}
        searchValue={search}
        onSearchChange={setSearch}
        toolbarActions={
          <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => setIncludeInactive(e.target.checked)}
              className="h-4 w-4 rounded border-erp-border"
            />
            {L.includeInactive}
          </label>
        }
        onRowClick={canManage ? openEdit : undefined}
        pageSize={Math.max(visibleRows.length, 1)}
        emptyMessage={L.noResults}
      />

      <Modal
        open={dialogOpen}
        title={editing ? L.editAccountGl : L.newAccountGl}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        wide
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="coa-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="coa-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.code} htmlFor="coa-code" required>
            <input
              id="coa-code"
              className={inputClass}
              value={form.code}
              maxLength={32}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
            />
          </Field>
          <Field label={L.accountType} htmlFor="coa-type" required>
            <select
              id="coa-type"
              className={inputClass}
              value={form.accountType}
              onChange={(e) => {
                const accountType = e.target.value as AccountType;
                setForm({
                  ...form,
                  accountType,
                  normalBalance: editing ? form.normalBalance : defaultNormalBalance(accountType),
                });
              }}
            >
              {ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {typeLabels[t]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.nameEn} htmlFor="coa-name-en" required>
            <input
              id="coa-name-en"
              className={inputClass}
              value={form.nameEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
            />
          </Field>
          <Field label={L.nameAr} htmlFor="coa-name-ar" required>
            <input
              id="coa-name-ar"
              dir="rtl"
              className={inputClass}
              value={form.nameAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
            />
          </Field>
          <Field label={L.parentAccount} htmlFor="coa-parent">
            <select
              id="coa-parent"
              className={inputClass}
              value={form.parentId}
              onChange={(e) => setForm({ ...form, parentId: e.target.value })}
            >
              <option value="">{L.rootAccount}</option>
              {parentOptions.map((r) => (
                <option key={r.account.id} value={r.account.id}>
                  {r.account.code} - {pickLocalized(locale, r.account.nameEn, r.account.nameAr)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.normalBalance} htmlFor="coa-normal" required>
            <select
              id="coa-normal"
              className={inputClass}
              value={form.normalBalance}
              onChange={(e) => setForm({ ...form, normalBalance: e.target.value as NormalBalance })}
            >
              <option value="DEBIT">{L.normalDebit}</option>
              <option value="CREDIT">{L.normalCredit}</option>
            </select>
          </Field>
          <Field label={L.subType} htmlFor="coa-sub">
            <input
              id="coa-sub"
              className={inputClass}
              value={form.subType}
              maxLength={32}
              onChange={(e) => setForm({ ...form, subType: e.target.value })}
            />
          </Field>
          <Field label={`${L.currency} (${L.optional})`} htmlFor="coa-currency">
            <input
              id="coa-currency"
              dir="ltr"
              className={inputClass}
              value={form.currencyCode}
              maxLength={3}
              onChange={(e) => setForm({ ...form, currencyCode: e.target.value.toUpperCase() })}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-6 sm:col-span-2">
            <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
              <input
                type="checkbox"
                checked={form.isGroup}
                onChange={(e) => setForm({ ...form, isGroup: e.target.checked })}
                className="h-4 w-4 rounded border-erp-border"
              />
              {L.isGroup}
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
              <input
                type="checkbox"
                checked={form.requiresPartner}
                onChange={(e) => setForm({ ...form, requiresPartner: e.target.checked })}
                className="h-4 w-4 rounded border-erp-border"
              />
              {L.requiresPartner}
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
          </div>
        </form>
      </Modal>
    </PageFrame>
  );
}
