'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { DOCUMENT_STATUSES } from '@erp/shared/document-lifecycle';
import { formatMoneyDisplay } from '@/lib/i18n';
import { toPagedResult, withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useDebounced, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  PageFrame,
  Pill,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { PagedResult, PaymentEntry, PaymentStatus, PaymentType } from '@/features/finance-admin/types';

const PAGE_SIZE = 20;

const STATUS_TONE: Record<PaymentStatus, 'slate' | 'amber' | 'blue' | 'green' | 'rose'> = {
  DRAFT: 'slate',
  PENDING_APPROVAL: 'amber',
  APPROVED: 'blue',
  POSTED: 'green',
  REVERSED: 'rose',
};

export default function PaymentsListPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const router = useRouter();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounced(search);
  const [status, setStatus] = useState('');
  const [paymentType, setPaymentType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const path = withQuery('/treasury/payments', {
    page,
    pageSize: PAGE_SIZE,
    search: debouncedSearch,
    status,
    paymentType,
    from,
    to,
  });
  const list = useApiQuery<PagedResult<PaymentEntry>>(path, L.loadFailed);
  const paged = toPagedResult<PaymentEntry>(list.data, PAGE_SIZE);
  const base = `/${locale}/treasury/payments`;

  const columns: ReadonlyArray<ErpColumn<PaymentEntry>> = [
    {
      key: 'docNumber',
      header: L.paymentNumber,
      render: (r) => (
        <Link
          href={`${base}/${r.id}`}
          onClick={(e) => e.stopPropagation()}
          className="font-mono text-xs font-semibold text-erp-primary hover:underline"
        >
          {r.docNumber}
        </Link>
      ),
    },
    { key: 'date', header: L.date, render: (r) => r.paymentDate },
    {
      key: 'type',
      header: L.type,
      render: (r) => (
        <Pill tone={r.paymentType === 'RECEIPT' ? 'green' : 'amber'}>
          {r.paymentType === 'RECEIPT' ? L.receiptShort : L.paymentShort}
        </Pill>
      ),
    },
    { key: 'ref', header: L.referenceNo, render: (r) => r.referenceNo ?? '' },
    {
      key: 'amount',
      header: L.amount,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.amount, locale, r.currencyCode)}
        </span>
      ),
    },
    {
      key: 'status',
      header: L.status,
      render: (r) => <Pill tone={STATUS_TONE[r.status]}>{dict.statuses[r.status]}</Pill>,
    },
  ];

  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setPaymentType('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  return (
    <PageFrame
      dir={dir}
      title={L.paymentsTitle}
      subtitle={L.paymentsSubtitle}
      actions={
        can('treasury:payment:create') ? (
          <Link href={`${base}/new`} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newPayment}
          </Link>
        ) : null
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-erp-border bg-erp-surface p-4">
        <div>
          <label htmlFor="pf-status" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.status}
          </label>
          <select
            id="pf-status"
            className={inputClass}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{L.all}</option>
            {DOCUMENT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {dict.statuses[s]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="pf-type" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.type}
          </label>
          <select
            id="pf-type"
            className={inputClass}
            value={paymentType}
            onChange={(e) => {
              setPaymentType(e.target.value as PaymentType | '');
              setPage(1);
            }}
          >
            <option value="">{L.all}</option>
            <option value="RECEIPT">{L.receiptShort}</option>
            <option value="PAYMENT">{L.paymentShort}</option>
          </select>
        </div>
        <div>
          <label htmlFor="pf-from" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.from}
          </label>
          <input
            id="pf-from"
            type="date"
            className={inputClass}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <div>
          <label htmlFor="pf-to" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.to}
          </label>
          <input
            id="pf-to"
            type="date"
            className={inputClass}
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <button type="button" onClick={resetFilters} className={secondaryButtonClass}>
          {L.reset}
        </button>
      </div>

      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<PaymentEntry>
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
        searchPlaceholder={L.searchPayments}
        onRowClick={(r) => router.push(`${base}/${r.id}`)}
        page={page}
        pageSize={PAGE_SIZE}
        totalRows={paged.total}
        onPageChange={setPage}
        emptyMessage={L.noResults}
      />
    </PageFrame>
  );
}
