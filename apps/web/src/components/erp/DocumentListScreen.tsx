'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, RefreshCw } from 'lucide-react';
import { DOCUMENT_STATUSES } from '@erp/shared/document-lifecycle';
import { hasClientPermission } from '@/lib/auth';
import { findDocType, type CommercialDocumentRecord, type DocDomain } from '@/lib/documents';
import { buildQuery, formatMoneyOrDash } from '@/lib/format';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { extractItems } from '@/lib/resource-form';
import { useApiQuery } from '@/lib/use-api-query';
import { useSession } from '@/lib/use-locale';
import { LOOKUP_LIMIT, useLookupRows, type PartnerLookupRow } from '@/lib/use-lookups';
import { ErpDataTable, type ErpColumn } from './ErpDataTable';
import { ErrorAlert, PageHeader, StatusBadge, inputClass, primaryButtonClass, secondaryButtonClass } from './Feedback';

export interface DocumentListScreenProps {
  locale: Locale;
  dict: ErpDictionary;
  domain: DocDomain;
  slug: string;
}

const PAGE_SIZE = 25;

export function DocumentListScreen({ locale, dict, domain, slug }: DocumentListScreenProps) {
  const router = useRouter();
  const cfg = findDocType(domain, slug);
  const session = useSession();
  const canCreate = cfg && session ? hasClientPermission(cfg.permissions.create, session) : false;
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const partners = useLookupRows<PartnerLookupRow>(`/master-data/partners?${LOOKUP_LIMIT}`);
  const path = cfg
    ? `/${domain}/documents${buildQuery({ docType: cfg.docType, page, pageSize: PAGE_SIZE, search, status })}`
    : null;
  const query = useApiQuery<unknown>(path, { fallbackError: dict.pages.loadFailed });

  const rows = useMemo(() => extractItems<CommercialDocumentRecord>(query.data), [query.data]);
  const total =
    query.data !== null && typeof query.data === 'object' && 'total' in query.data
      ? Number((query.data as { total: unknown }).total) || rows.length
      : rows.length;

  if (!cfg) {
    return <ErrorAlert message={dict.pages.documentNotFound} dict={dict} />;
  }

  const base = `/${locale}/${domain}/${slug}`;
  const partnerName = (id: string) => {
    const p = partners.rows.find((x) => x.id === id);
    return p ? pickLocalized(locale, p.nameEn, p.nameAr) : '—';
  };

  const columns: ErpColumn<CommercialDocumentRecord>[] = [
    {
      key: 'docNumber',
      header: dict.fields.docNumber,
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
    { key: 'docDate', header: dict.fields.docDate, render: (r) => r.docDate.slice(0, 10) },
    {
      key: 'partner',
      header: domain === 'sales' ? dict.fields.customer : dict.fields.supplier,
      render: (r) => partnerName(r.partnerId),
    },
    { key: 'status', header: dict.common.status, render: (r) => <StatusBadge status={r.status} dict={dict} /> },
    {
      key: 'grandTotal',
      header: dict.fields.grandTotal,
      numeric: true,
      render: (r) => formatMoneyOrDash(r.grandTotal, locale, r.currencyCode),
    },
    {
      key: 'paidAmount',
      header: dict.fields.paidAmount,
      numeric: true,
      render: (r) => formatMoneyOrDash(r.paidAmount, locale, r.currencyCode),
    },
  ];

  return (
    <div>
      <PageHeader
        title={dict.nav[cfg.navKey]}
        actions={
          <>
            <button type="button" onClick={() => query.refetch()} className={secondaryButtonClass} aria-label={dict.pages.refresh}>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">{dict.pages.refresh}</span>
            </button>
            {canCreate ? (
              <Link href={`${base}/new`} className={primaryButtonClass}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{dict.actions.create}</span>
              </Link>
            ) : null}
          </>
        }
      />
      <div className="space-y-4">
        {query.error ? <ErrorAlert message={query.error} dict={dict} onRetry={query.refetch} /> : null}
        <ErpDataTable<CommercialDocumentRecord>
          locale={locale}
          dict={dict}
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.id}
          loading={query.loading}
          searchValue={searchInput}
          onSearchChange={setSearchInput}
          page={page}
          pageSize={PAGE_SIZE}
          totalRows={total}
          onPageChange={setPage}
          onRowClick={(r) => router.push(`${base}/${r.id}`)}
          toolbarActions={
            <>
              <label className="sr-only" htmlFor="doc-status-filter">
                {dict.common.status}
              </label>
              <select
                id="doc-status-filter"
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPage(1);
                }}
                className={`${inputClass} !w-auto`}
              >
                <option value="">{dict.pages.allStatuses}</option>
                {DOCUMENT_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {dict.statuses[s]}
                  </option>
                ))}
              </select>
            </>
          }
        />
      </div>
    </div>
  );
}
