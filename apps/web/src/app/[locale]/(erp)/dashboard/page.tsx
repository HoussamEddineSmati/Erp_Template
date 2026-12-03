'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { ErrorAlert, LoadingBlock, PageHeader, StatusBadge } from '@/components/erp/Feedback';
import type { DashboardRecentDocument, DashboardSummary } from '@/lib/dashboard-types';
import { recentDocumentHref } from '@/lib/dashboard-types';
import { findDocTypeByApiType } from '@/lib/documents';
import { buildQuery, formatMoneyOrDash, todayIso } from '@/lib/format';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { useLocaleBundle, useSession } from '@/lib/use-locale';
import { useApiQuery } from '@/lib/use-api-query';

function KpiCard({
  label,
  value,
  tone = 'default',
  badge,
  hint,
}: {
  label: string;
  value: string;
  tone?: 'default' | 'warn';
  badge?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-erp-border bg-erp-surface p-4 shadow-sm">
      <p className="flex items-center justify-between gap-2 text-xs font-medium text-erp-muted text-start">
        <span>{label}</span>
        {badge ? (
          <span dir="ltr" className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
            {badge}
          </span>
        ) : null}
      </p>
      <p
        className={`mt-2 text-2xl font-bold tabular-nums text-start ${
          tone === 'warn' ? 'text-amber-700' : 'text-erp-ink'
        }`}
      >
        {value}
      </p>
      {hint ? <p className="mt-1 text-xs text-erp-muted text-start">{hint}</p> : null}
    </div>
  );
}

function SectionBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500 text-start">{title}</h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{children}</div>
    </section>
  );
}

function docTypeLabel(dict: ErpDictionary, doc: DashboardRecentDocument): string {
  if (doc.kind === 'PAYMENT') {
    return dict.nav.payments;
  }
  const cfg = findDocTypeByApiType(doc.kind === 'SALES' ? 'sales' : 'purchasing', doc.docType);
  return cfg ? dict.nav[cfg.navKey] : doc.docType;
}

function kindLabel(dict: ErpDictionary, kind: DashboardRecentDocument['kind']): string {
  switch (kind) {
    case 'SALES':
      return dict.pages.kindSales;
    case 'PURCHASE':
      return dict.pages.kindPurchase;
    default:
      return dict.pages.kindPayment;
  }
}

function recentColumns(locale: Locale, dict: ErpDictionary): ErpColumn<DashboardRecentDocument>[] {
  return [
    {
      key: 'docNumber',
      header: dict.fields.docNumber,
      render: (row) => <span className="font-mono text-xs">{row.docNumber ?? '—'}</span>,
    },
    { key: 'kind', header: dict.pages.documentKind, render: (row) => kindLabel(dict, row.kind) },
    { key: 'docType', header: dict.pages.documentType, render: (row) => docTypeLabel(dict, row) },
    { key: 'docDate', header: dict.fields.docDate, render: (row) => row.docDate.slice(0, 10) },
    {
      key: 'partner',
      header: dict.fields.partner,
      render: (row) => pickLocalized(locale, row.partnerNameEn, row.partnerNameAr) || '—',
    },
    { key: 'status', header: dict.common.status, render: (row) => <StatusBadge status={row.status} dict={dict} /> },
    {
      key: 'grandTotal',
      header: dict.fields.grandTotal,
      numeric: true,
      render: (row) => formatMoneyOrDash(row.grandTotal, locale, row.currencyCode),
    },
  ];
}

export default function DashboardPage() {
  const { locale, dict } = useLocaleBundle();
  const router = useRouter();
  const session = useSession();
  const [asOf] = useState(() => todayIso());
  const [scopeChoice, setScope] = useState<'branch' | 'all'>('branch');
  const activeBranchId = session?.branchId || session?.user?.defaultBranchId || '';
  const branchAvailable = activeBranchId !== '';
  // 'branch' scope sends the session branch; wait for the session to be read before querying.
  const scope: 'branch' | 'all' = branchAvailable ? scopeChoice : 'all';
  const waitingForSession = session === null;
  const summary = useApiQuery<DashboardSummary>(
    waitingForSession
      ? null
      : `/dashboard/summary${buildQuery({ asOf, branchId: scope === 'branch' ? activeBranchId : undefined })}`,
    { fallbackError: dict.pages.loadFailed },
  );

  const data = summary.data;
  const base = data?.baseCurrency;
  const money = (value: string | null) => formatMoneyOrDash(value, locale, base);
  const hasAnySection = Boolean(data && (data.sales || data.purchasing || data.treasury || data.inventory));

  return (
    <div className="space-y-8">
      <PageHeader
        title={dict.nav.dashboard}
        subtitle={`${dict.pages.dashboardSubtitle}${data ? ` · ${dict.pages.asOf} ${data.asOf}` : ''}`}
      />

      <div role="group" aria-label={dict.pages.scopeLabel} className="inline-flex rounded-lg border border-erp-border bg-erp-surface p-0.5 text-sm">
        {(
          [
            ['branch', dict.pages.scopeActiveBranch],
            ['all', dict.pages.scopeAllBranches],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            disabled={value === 'branch' && !branchAvailable}
            aria-pressed={scope === value}
            onClick={() => setScope(value)}
            className={`rounded-md px-3 py-1.5 font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary ${
              scope === value ? 'bg-erp-primary text-white' : 'text-erp-ink hover:bg-slate-50'
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            {label}
          </button>
        ))}
      </div>

      {summary.error ? <ErrorAlert message={summary.error} dict={dict} onRetry={summary.refetch} /> : null}
      {summary.loading && !data ? <LoadingBlock dict={dict} /> : null}

      {data ? (
        <>
          {!hasAnySection && data.recentDocuments.length === 0 ? (
            <p className="rounded-xl border border-erp-border bg-erp-surface px-4 py-10 text-center text-sm text-erp-muted">
              {dict.pages.noSummary}
            </p>
          ) : null}

          {data.sales ? (
            <SectionBlock title={dict.pages.salesSummary}>
              <KpiCard label={dict.pages.receivables} value={money(data.sales.receivablesOutstanding)} />
              <KpiCard label={dict.pages.postedMtd} value={money(data.sales.postedMonthToDate)} />
              <KpiCard label={dict.pages.openInvoices} value={String(data.sales.openInvoiceCount)} />
              <KpiCard
                label={dict.pages.pendingApproval}
                value={String(data.sales.pendingApprovalCount)}
                tone={data.sales.pendingApprovalCount > 0 ? 'warn' : 'default'}
              />
              <KpiCard label={dict.pages.draftDocuments} value={String(data.sales.draftCount)} />
            </SectionBlock>
          ) : null}

          {data.purchasing ? (
            <SectionBlock title={dict.pages.purchasingSummary}>
              <KpiCard label={dict.pages.payables} value={money(data.purchasing.payablesOutstanding)} />
              <KpiCard label={dict.pages.postedMtd} value={money(data.purchasing.postedMonthToDate)} />
              <KpiCard label={dict.pages.openBills} value={String(data.purchasing.openBillCount)} />
              <KpiCard
                label={dict.pages.pendingApproval}
                value={String(data.purchasing.pendingApprovalCount)}
                tone={data.purchasing.pendingApprovalCount > 0 ? 'warn' : 'default'}
              />
              <KpiCard label={dict.pages.draftDocuments} value={String(data.purchasing.draftCount)} />
            </SectionBlock>
          ) : null}

          {data.treasury ? (
            <SectionBlock title={dict.pages.treasurySummary}>
              <KpiCard
                label={dict.pages.pendingPayments}
                value={String(data.treasury.pendingApprovalCount)}
                tone={data.treasury.pendingApprovalCount > 0 ? 'warn' : 'default'}
              />
              {data.treasury.accounts.map((account) => (
                <KpiCard
                  key={account.id}
                  label={`${account.code} — ${pickLocalized(locale, account.nameEn, account.nameAr)}`}
                  badge={account.currencyCode}
                  hint={account.balance === null ? dict.pages.noAccessBalance : undefined}
                  value={formatMoneyOrDash(account.balance, locale, account.balanceCurrency)}
                />
              ))}
            </SectionBlock>
          ) : null}

          {data.inventory ? (
            <SectionBlock title={dict.pages.inventorySummary}>
              <KpiCard label={dict.pages.stockValue} value={money(data.inventory.stockValue)} hint={data.inventory.stockValue === null ? dict.pages.noAccessBalance : undefined} />
              <KpiCard label={dict.pages.itemsInStock} value={data.inventory.itemsInStockCount === null ? '—' : String(data.inventory.itemsInStockCount)}
                hint={data.inventory.itemsInStockCount === null ? dict.pages.noAccessBalance : undefined}
              />
              <KpiCard label={dict.pages.warehouseCount} value={String(data.inventory.warehouseCount)} />
            </SectionBlock>
          ) : null}

          <section aria-label={dict.pages.recentDocuments}>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500 text-start">
              {dict.pages.recentDocuments}
            </h2>
            <ErpDataTable<DashboardRecentDocument>
              locale={locale}
              dict={dict}
              columns={recentColumns(locale, dict)}
              rows={data.recentDocuments}
              getRowKey={(row) => `${row.kind}-${row.id}`}
              onRowClick={(row) => {
                const href = recentDocumentHref(locale, row);
                if (href) {
                  router.push(href);
                }
              }}
            />
          </section>
        </>
      ) : null}
    </div>
  );
}
