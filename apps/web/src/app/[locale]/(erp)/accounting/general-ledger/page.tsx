'use client';

import { useMemo, useState, type FormEvent } from 'react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import { toArray, withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  PageFrame,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { GeneralLedgerEntry, GeneralLedgerReport, LedgerAccount } from '@/features/finance-admin/types';

interface Filters {
  accountId: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = { accountId: '', from: '', to: '' };

export default function GeneralLedgerPage() {
  const { locale, dir, dict, L, can, ready } = useFinance();
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const allowed = can('accounting:report:read');

  const accountsQuery = useApiQuery<LedgerAccount[]>(
    ready && allowed ? withQuery('/accounting/accounts', { includeInactive: true }) : null,
    L.loadFailed,
  );
  const accounts = useMemo(() => toArray<LedgerAccount>(accountsQuery.data), [accountsQuery.data]);

  const path =
    ready && allowed && applied.accountId !== ''
      ? withQuery('/accounting/reports/general-ledger', {
          accountId: applied.accountId,
          from: applied.from,
          to: applied.to,
        })
      : null;
  const report = useApiQuery<GeneralLedgerReport>(path, L.loadFailed);
  const data = report.data;

  const rangeInvalid = draft.from !== '' && draft.to !== '' && draft.from > draft.to;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.accountId !== '' && !rangeInvalid) {
      setApplied(draft);
    }
  };

  const columns: ReadonlyArray<ErpColumn<GeneralLedgerEntry>> = [
    { key: 'date', header: L.date, render: (r) => r.postingDate },
    {
      key: 'entry',
      header: L.entryNumber,
      render: (r) => <span className="font-mono text-xs font-semibold">{r.entryNumber}</span>,
    },
    {
      key: 'desc',
      header: L.description,
      render: (r) => r.description ?? r.memo ?? `${r.sourceDocType} ${r.sourceDocNumber}`,
    },
    {
      key: 'debit',
      header: L.debit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.baseDebit, locale)}
        </span>
      ),
    },
    {
      key: 'credit',
      header: L.credit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.baseCredit, locale)}
        </span>
      ),
    },
    {
      key: 'running',
      header: L.runningBalance,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.runningBalance, locale)}
        </span>
      ),
    },
  ];

  return (
    <PageFrame dir={dir} title={L.generalLedgerTitle} subtitle={L.generalLedgerSubtitle}>
      <form
        onSubmit={onSubmit}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-erp-border bg-erp-surface p-4"
        noValidate
      >
        <Field label={L.account} htmlFor="gl-account" required className="min-w-64 flex-1">
          <select
            id="gl-account"
            className={inputClass}
            value={draft.accountId}
            onChange={(e) => setDraft({ ...draft, accountId: e.target.value })}
          >
            <option value="">{accountsQuery.loading ? L.loading : L.select}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} - {pickLocalized(locale, a.nameEn, a.nameAr)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={L.from} htmlFor="gl-from">
          <input
            id="gl-from"
            type="date"
            className={inputClass}
            value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
          />
        </Field>
        <Field label={L.to} htmlFor="gl-to" error={rangeInvalid ? L.issueDate : null}>
          <input
            id="gl-to"
            type="date"
            className={inputClass}
            value={draft.to}
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          />
        </Field>
        <button type="submit" disabled={draft.accountId === '' || rangeInvalid} className={primaryButtonClass}>
          {L.runReport}
        </button>
        <button
          type="button"
          className={secondaryButtonClass}
          onClick={() => {
            setDraft(EMPTY_FILTERS);
            setApplied(EMPTY_FILTERS);
          }}
        >
          {L.reset}
        </button>
      </form>

      {ready && !allowed ? <EmptyBlock label={L.noPermission} /> : null}
      <ErrorAlert message={accountsQuery.error} onRetry={accountsQuery.reload} retryLabel={L.retry} />
      <ErrorAlert message={report.error} onRetry={report.reload} retryLabel={L.retry} />

      {applied.accountId === '' ? (
        <EmptyBlock label={L.selectAccountPrompt} />
      ) : (
        <>
          {data ? (
            <dl className="grid gap-3 rounded-xl border border-erp-border bg-erp-surface p-4 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.openingBalance}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                  {formatMoneyDisplay(data.openingBalance, locale)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.debit}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                  {formatMoneyDisplay(data.periodDebit, locale)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.credit}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                  {formatMoneyDisplay(data.periodCredit, locale)}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.closingBalance}</dt>
                <dd className="mt-0.5 font-semibold tabular-nums" dir="ltr">
                  {formatMoneyDisplay(data.closingBalance, locale)}
                </dd>
              </div>
            </dl>
          ) : null}
          <ErpDataTable<GeneralLedgerEntry>
            locale={locale}
            dict={dict}
            columns={columns}
            rows={data?.entries ?? []}
            getRowKey={(r) => `${r.journalEntryId}-${r.lineNo}`}
            loading={report.loading}
            pageSize={Math.max(data?.entries.length ?? 1, 1)}
            emptyMessage={L.noResults}
          />
        </>
      )}
    </PageFrame>
  );
}
