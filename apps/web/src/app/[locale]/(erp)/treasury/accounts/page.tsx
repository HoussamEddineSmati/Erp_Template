'use client';

import { useCallback, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPatch, apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import { errorMessageOf, toArray, toPagedResult, withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useDebounced, useFinance } from '@/features/finance-admin/hooks';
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
import type { BankCashAccount, BankCashType, LedgerAccount, PagedResult } from '@/features/finance-admin/types';

const PAGE_SIZE = 20;

interface AccountFormState {
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: BankCashType;
  glAccountId: string;
  currencyCode: string;
  bankName: string;
  iban: string;
  isActive: boolean;
}

const EMPTY_FORM: AccountFormState = {
  code: '',
  nameEn: '',
  nameAr: '',
  accountType: 'BANK',
  glAccountId: '',
  currencyCode: 'SAR',
  bankName: '',
  iban: '',
  isActive: true,
};

function formFromAccount(a: BankCashAccount): AccountFormState {
  return {
    code: a.code,
    nameEn: a.nameEn,
    nameAr: a.nameAr,
    accountType: a.accountType,
    glAccountId: a.glAccountId,
    currencyCode: a.currencyCode,
    bankName: a.bankName ?? '',
    iban: a.iban ?? '',
    isActive: a.isActive,
  };
}

export default function BankCashAccountsPage() {
  const { locale, dir, dict, L, can, ready } = useFinance();
  const canReadCoa = can('accounting:coa:read');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [includeInactive, setIncludeInactive] = useState(false);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<BankCashAccount | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<AccountFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const listPath = withQuery('/treasury/bank-cash-accounts', {
    page,
    pageSize: PAGE_SIZE,
    search: debouncedSearch,
    includeInactive,
  });
  const list = useApiQuery<PagedResult<BankCashAccount>>(listPath, L.loadFailed);
  const glQuery = useApiQuery<LedgerAccount[]>(
    (creating || editing) && canReadCoa ? withQuery('/accounting/accounts', { isGroup: false }) : null,
    L.loadFailed,
  );

  const paged = toPagedResult<BankCashAccount>(list.data, PAGE_SIZE);
  const glAccounts = toArray<LedgerAccount>(glQuery.data);
  const canManage = can('treasury:account:manage');
  const coaDenied = ready && !canReadCoa;
  const dialogOpen = creating || editing !== null;

  const closeDialog = useCallback(() => {
    setCreating(false);
    setEditing(null);
    setFormError(null);
  }, []);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormError(null);
    setNotice(null);
    setEditing(null);
    setCreating(true);
  };

  const openEdit = (row: BankCashAccount) => {
    if (!canManage) {
      return;
    }
    setForm(formFromAccount(row));
    setFormError(null);
    setNotice(null);
    setCreating(false);
    setEditing(row);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (
      form.code.trim() === '' ||
      form.nameEn.trim() === '' ||
      form.nameAr.trim() === '' ||
      form.glAccountId === '' ||
      !/^[A-Za-z]{3}$/.test(form.currencyCode.trim())
    ) {
      setFormError(L.requiredField);
      return;
    }
    setSaving(true);
    try {
      const currencyCode = form.currencyCode.trim().toUpperCase();
      if (editing) {
        await apiPatch(`/treasury/bank-cash-accounts/${editing.id}`, {
          code: form.code.trim(),
          nameEn: form.nameEn.trim(),
          nameAr: form.nameAr.trim(),
          accountType: form.accountType,
          glAccountId: form.glAccountId,
          currencyCode,
          bankName: form.bankName.trim() === '' ? null : form.bankName.trim(),
          iban: form.iban.trim() === '' ? null : form.iban.trim(),
          isActive: form.isActive,
        });
      } else {
        await apiPost('/treasury/bank-cash-accounts', {
          code: form.code.trim(),
          nameEn: form.nameEn.trim(),
          nameAr: form.nameAr.trim(),
          accountType: form.accountType,
          glAccountId: form.glAccountId,
          currencyCode,
          bankName: form.bankName.trim() === '' ? undefined : form.bankName.trim(),
          iban: form.iban.trim() === '' ? undefined : form.iban.trim(),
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

  const columns: ReadonlyArray<ErpColumn<BankCashAccount>> = [
    {
      key: 'code',
      header: L.code,
      render: (r) => <span className="font-mono text-xs font-semibold">{r.code}</span>,
    },
    { key: 'name', header: L.name, render: (r) => pickLocalized(locale, r.nameEn, r.nameAr) },
    {
      key: 'type',
      header: L.type,
      render: (r) => (
        <Pill tone={r.accountType === 'BANK' ? 'blue' : 'slate'}>
          {r.accountType === 'BANK' ? L.bank : L.cash}
        </Pill>
      ),
    },
    { key: 'bank', header: L.bankName, render: (r) => r.bankName ?? '' },
    {
      key: 'iban',
      header: L.iban,
      render: (r) => <span dir="ltr" className="font-mono text-xs">{r.iban ?? ''}</span>,
    },
    { key: 'currency', header: L.currency, render: (r) => r.currencyCode },
    {
      key: 'active',
      header: L.status,
      render: (r) => (
        <Pill tone={r.isActive ? 'green' : 'slate'}>{r.isActive ? L.active : L.inactive}</Pill>
      ),
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.accountsTitle}
      subtitle={L.accountsSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newAccount}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<BankCashAccount>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={paged.items}
        getRowKey={(r) => r.id}
        loading={list.loading}
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder={L.searchAccounts}
        toolbarActions={
          <label className="inline-flex items-center gap-2 text-sm text-erp-ink">
            <input
              type="checkbox"
              checked={includeInactive}
              onChange={(e) => {
                setIncludeInactive(e.target.checked);
                setPage(1);
              }}
              className="h-4 w-4 rounded border-erp-border"
            />
            {L.includeInactive}
          </label>
        }
        onRowClick={canManage ? openEdit : undefined}
        page={page}
        pageSize={PAGE_SIZE}
        totalRows={paged.total}
        onPageChange={setPage}
        emptyMessage={L.noResults}
      />

      <Modal
        open={dialogOpen}
        title={editing ? L.editAccount : L.newAccount}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="bank-cash-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="bank-cash-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.code} htmlFor="bc-code" required>
            <input
              id="bc-code"
              className={inputClass}
              value={form.code}
              maxLength={32}
              onChange={(e) => setForm({ ...form, code: e.target.value })}
            />
          </Field>
          <Field label={L.accountType} htmlFor="bc-type" required>
            <select
              id="bc-type"
              className={inputClass}
              value={form.accountType}
              onChange={(e) => setForm({ ...form, accountType: e.target.value as BankCashType })}
            >
              <option value="BANK">{L.bank}</option>
              <option value="CASH">{L.cash}</option>
            </select>
          </Field>
          <Field label={L.nameEn} htmlFor="bc-name-en" required>
            <input
              id="bc-name-en"
              className={inputClass}
              value={form.nameEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
            />
          </Field>
          <Field label={L.nameAr} htmlFor="bc-name-ar" required>
            <input
              id="bc-name-ar"
              dir="rtl"
              className={inputClass}
              value={form.nameAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
            />
          </Field>
          <Field label={L.glAccount} htmlFor="bc-gl" required error={coaDenied ? L.noCoaAccess : glQuery.error}>
            <select
              id="bc-gl"
              className={inputClass}
              value={form.glAccountId}
              disabled={coaDenied}
              onChange={(e) => setForm({ ...form, glAccountId: e.target.value })}
            >
              <option value="">{glQuery.loading ? L.loading : L.select}</option>
              {glAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} - {pickLocalized(locale, a.nameEn, a.nameAr)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.currency} htmlFor="bc-currency" required>
            <input
              id="bc-currency"
              dir="ltr"
              className={inputClass}
              value={form.currencyCode}
              maxLength={3}
              onChange={(e) => setForm({ ...form, currencyCode: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={L.bankName} htmlFor="bc-bank">
            <input
              id="bc-bank"
              className={inputClass}
              value={form.bankName}
              maxLength={200}
              onChange={(e) => setForm({ ...form, bankName: e.target.value })}
            />
          </Field>
          <Field label={L.iban} htmlFor="bc-iban">
            <input
              id="bc-iban"
              dir="ltr"
              className={inputClass}
              value={form.iban}
              maxLength={64}
              onChange={(e) => setForm({ ...form, iban: e.target.value })}
            />
          </Field>
          {editing ? (
            <label className="inline-flex items-center gap-2 text-sm text-erp-ink sm:col-span-2">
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
