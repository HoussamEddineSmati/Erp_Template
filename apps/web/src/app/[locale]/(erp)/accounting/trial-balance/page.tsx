'use client';

import { useState, type FormEvent } from 'react';
import { compareDecimal } from '@erp/shared/money';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import { withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  PageFrame,
  Pill,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { TrialBalanceReport, TrialBalanceRow } from '@/features/finance-admin/types';

interface Filters {
  from: string;
  to: string;
  includeZeroBalances: boolean;
}

const EMPTY_FILTERS: Filters = { from: '', to: '', includeZeroBalances: false };

export default function TrialBalancePage() {
  const { locale, dir, dict, L, can, ready } = useFinance();
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const allowed = can('accounting:report:read');

  const path = withQuery('/accounting/reports/trial-balance', {
    from: applied.from,
    to: applied.to,
    includeZeroBalances: applied.includeZeroBalances,
  });
  // Wait for the session so a permission-less user does not trigger a doomed request.
  const report = useApiQuery<TrialBalanceReport>(ready && allowed ? path : null, L.loadFailed);
  const data = report.data;
  const rowsLoading = !ready || report.loading;

  const rangeInvalid = draft.from !== '' && draft.to !== '' && draft.from > draft.to;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!rangeInvalid) {
      setApplied(draft);
    }
  };

  const balanced = data ? compareDecimal(data.totalDebit, data.totalCredit) === 0 : false;

  const columns: ReadonlyArray<ErpColumn<TrialBalanceRow>> = [
    {
      key: 'code',
      header: L.code,
      render: (r) => <span className={`font-mono text-xs ${r.isGroup ? 'font-bold' : ''}`}>{r.code}</span>,
    },
    { key: 'name', header: L.name, render: (r) => pickLocalized(locale, r.nameEn, r.nameAr) },
    { key: 'type', header: L.type, render: (r) => r.accountType },
    {
      key: 'debit',
      header: L.debit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.debit, locale)}
        </span>
      ),
    },
    {
      key: 'credit',
      header: L.credit,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.credit, locale)}
        </span>
      ),
    },
    {
      key: 'net',
      header: L.netBalance,
      numeric: true,
      render: (r) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(r.netBalance, locale)}
        </span>
      ),
    },
  ];

  return (
    <PageFrame dir={dir} title={L.trialBalanceTitle} subtitle={L.trialBalanceSubtitle}>
      <form
        onSubmit={onSubmit}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-erp-border bg-erp-surface p-4"
        noValidate
      >
        <Field label={L.from} htmlFor="tb-from">
          <input
            id="tb-from"
            type="date"
            className={inputClass}
            value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
          />
        </Field>
        <Field label={L.to} htmlFor="tb-to" error={rangeInvalid ? L.issueDate : null}>
          <input
            id="tb-to"
            type="date"
            className={inputClass}
            value={draft.to}
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          />
        </Field>
        <label className="inline-flex items-center gap-2 pb-2 text-sm text-erp-ink">
          <input
            type="checkbox"
            checked={draft.includeZeroBalances}
            onChange={(e) => setDraft({ ...draft, includeZeroBalances: e.target.checked })}
            className="h-4 w-4 rounded border-erp-border"
          />
          {L.includeZero}
        </label>
        <button type="submit" disabled={rangeInvalid} className={primaryButtonClass}>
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
      <ErrorAlert message={report.error} onRetry={report.reload} retryLabel={L.retry} />

      {allowed || !ready ? (
        <ErpDataTable<TrialBalanceRow>
          locale={locale}
          dict={dict}
          columns={columns}
          rows={data?.rows ?? []}
          getRowKey={(r) => r.accountId}
          loading={rowsLoading}
          pageSize={Math.max(data?.rows.length ?? 1, 1)}
          emptyMessage={L.noResults}
        />
      ) : null}

      {data ? (
        <div className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded-xl border border-erp-border bg-erp-surface px-4 py-3 text-sm">
          <span className="font-semibold">{L.total}</span>
          <span>
            <span className="text-erp-muted">{L.debit}: </span>
            <span className="font-semibold tabular-nums" dir="ltr">
              {formatMoneyDisplay(data.totalDebit, locale)}
            </span>
          </span>
          <span>
            <span className="text-erp-muted">{L.credit}: </span>
            <span className="font-semibold tabular-nums" dir="ltr">
              {formatMoneyDisplay(data.totalCredit, locale)}
            </span>
          </span>
          <Pill tone={balanced ? 'green' : 'rose'}>{balanced ? L.balanced : L.unbalanced}</Pill>
        </div>
      ) : null}
    </PageFrame>
  );
}
