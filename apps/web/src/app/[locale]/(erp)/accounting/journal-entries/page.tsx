'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { formatMoneyDisplay } from '@/lib/i18n';
import { toPagedResult, withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  PageFrame,
  Pill,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { JournalEntry, PagedResult } from '@/features/finance-admin/types';

const PAGE_SIZE = 20;

export default function JournalEntriesPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const router = useRouter();
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const path = withQuery('/accounting/journals', { page, pageSize: PAGE_SIZE, status, from, to });
  const list = useApiQuery<PagedResult<JournalEntry>>(path, L.loadFailed);
  const paged = toPagedResult<JournalEntry>(list.data, PAGE_SIZE);
  const base = `/${locale}/accounting/journal-entries`;

  const columns: ReadonlyArray<ErpColumn<JournalEntry>> = [
    {
      key: 'entry',
      header: L.entryNumber,
      render: (r) => (
        <Link
          href={`${base}/${r.id}`}
          onClick={(e) => e.stopPropagation()}
          className="font-mono text-xs font-semibold text-erp-primary hover:underline"
        >
          {r.entryNumber}
        </Link>
      ),
    },
    { key: 'date', header: L.postingDate, render: (r) => r.postingDate },
    {
      key: 'source',
      header: L.source,
      render: (r) => (
        <span className="text-xs">
          {r.sourceModule} / {r.sourceDocType}
          {r.sourceDocNumber ? ` (${r.sourceDocNumber})` : ''}
        </span>
      ),
    },
    { key: 'memo', header: L.memo, render: (r) => r.memo ?? '' },
    {
      key: 'debit',
      header: L.totalDebit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.totalDebit, locale)}
        </span>
      ),
    },
    {
      key: 'credit',
      header: L.totalCredit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.totalCredit, locale)}
        </span>
      ),
    },
    {
      key: 'status',
      header: L.status,
      render: (r) => (
        <Pill tone={r.status === 'POSTED' ? 'green' : 'rose'}>
          {r.status === 'POSTED' ? L.statusPosted : L.statusReversed}
        </Pill>
      ),
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.journalsTitle}
      subtitle={L.journalsSubtitle}
      actions={
        can('accounting:journal:create') ? (
          <Link href={`${base}/new`} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newJournal}
          </Link>
        ) : null
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-erp-border bg-erp-surface p-4">
        <div>
          <label htmlFor="jf-status" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.status}
          </label>
          <select
            id="jf-status"
            className={inputClass}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
            }}
          >
            <option value="">{L.all}</option>
            <option value="POSTED">{L.statusPosted}</option>
            <option value="REVERSED">{L.statusReversed}</option>
          </select>
        </div>
        <div>
          <label htmlFor="jf-from" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.from}
          </label>
          <input
            id="jf-from"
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
          <label htmlFor="jf-to" className="mb-1 block text-xs font-semibold text-slate-700">
            {L.to}
          </label>
          <input
            id="jf-to"
            type="date"
            className={inputClass}
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setPage(1);
            }}
          />
        </div>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => {
            setStatus('');
            setFrom('');
            setTo('');
            setPage(1);
          }}
        >
          {L.reset}
        </button>
      </div>

      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<JournalEntry>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={paged.items}
        getRowKey={(r) => r.id}
        loading={list.loading}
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
