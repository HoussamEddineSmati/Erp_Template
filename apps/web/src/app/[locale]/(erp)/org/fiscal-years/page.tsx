'use client';

import { useMemo, useState } from 'react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { ErrorAlert, StatusBadge, SuccessNote, inputClass, secondaryButtonClass } from '@/components/erp/Feedback';
import { codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { apiPatch } from '@/lib/api-client';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { fiscalYearFields } from '@/lib/resource-configs';
import { extractItems } from '@/lib/resource-form';
import { getErrorMessage, useApiQuery } from '@/lib/use-api-query';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface FiscalYearRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  startDate: string;
  endDate: string;
  isClosed: boolean;
}

type PeriodStatus = 'OPEN' | 'CLOSED' | 'LOCKED';

interface FiscalPeriodRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  periodNumber: number;
  startDate: string;
  endDate: string;
  status: PeriodStatus;
}

const PERIOD_STATUSES: ReadonlyArray<PeriodStatus> = ['OPEN', 'CLOSED', 'LOCKED'];

function FiscalPeriodsPanel({
  locale,
  dict,
  canManage,
}: {
  locale: Locale;
  dict: ErpDictionary;
  canManage: boolean;
}) {
  const years = useApiQuery<FiscalYearRow[]>('/org/fiscal-years', { fallbackError: dict.pages.loadFailed });
  const [selectedYear, setSelectedYear] = useState('');
  const periods = useApiQuery<FiscalPeriodRow[]>(
    selectedYear ? `/org/fiscal-periods?fiscalYearId=${selectedYear}` : null,
    { fallbackError: dict.pages.loadFailed },
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const changeStatus = async (period: FiscalPeriodRow, status: PeriodStatus) => {
    setBusyId(period.id);
    setActionError(null);
    setNotice(null);
    try {
      await apiPatch(`/org/fiscal-periods/${period.id}/status`, { status });
      setNotice(dict.pages.saved);
      periods.refetch();
    } catch (err) {
      setActionError(getErrorMessage(err, dict.pages.actionFailed));
    } finally {
      setBusyId(null);
    }
  };

  const columns: ErpColumn<FiscalPeriodRow>[] = [
    { key: 'periodNumber', header: '#', numeric: true, render: (r) => String(r.periodNumber) },
    codeColumn<FiscalPeriodRow>(dict),
    nameColumn<FiscalPeriodRow>(locale, dict),
    { key: 'startDate', header: dict.pages.startDate, render: (r) => r.startDate.slice(0, 10) },
    { key: 'endDate', header: dict.pages.endDate, render: (r) => r.endDate.slice(0, 10) },
    { key: 'status', header: dict.pages.periodStatus, render: (r) => <StatusBadge status={r.status} dict={dict} /> },
  ];

  return (
    <section aria-label={dict.pages.fiscalPeriods} className="mt-10 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold text-erp-ink">{dict.pages.fiscalPeriods}</h2>
        <div className="w-full max-w-xs">
          <label htmlFor="fiscal-year-select" className="sr-only">
            {dict.pages.fiscalYears}
          </label>
          <select
            id="fiscal-year-select"
            value={selectedYear}
            onChange={(e) => setSelectedYear(e.target.value)}
            className={inputClass}
          >
            <option value="">{dict.pages.select}</option>
            {(years.data ?? []).map((year) => (
              <option key={year.id} value={year.id}>
                {year.code} — {pickLocalized(locale, year.nameEn, year.nameAr)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {years.error ? <ErrorAlert message={years.error} dict={dict} onRetry={years.refetch} /> : null}
      {periods.error ? <ErrorAlert message={periods.error} dict={dict} onRetry={periods.refetch} /> : null}
      {actionError ? <ErrorAlert message={actionError} dict={dict} /> : null}
      {notice ? <SuccessNote message={notice} /> : null}

      {selectedYear ? (
        <ErpDataTable<FiscalPeriodRow>
          locale={locale}
          dict={dict}
          columns={columns}
          rows={extractItems<FiscalPeriodRow>(periods.data)}
          getRowKey={(r) => r.id}
          loading={periods.loading}
          emptyMessage={dict.pages.noPeriods}
          rowActions={
            canManage
              ? (row) => (
                  <>
                    {PERIOD_STATUSES.filter((s) => s !== row.status).map((status) => (
                      <button
                        key={status}
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => void changeStatus(row, status)}
                        className={`${secondaryButtonClass} !px-2.5 !py-1 text-xs`}
                      >
                        {dict.statuses[status]}
                      </button>
                    ))}
                  </>
                )
              : undefined
          }
        />
      ) : (
        <p className="rounded-xl border border-erp-border bg-erp-surface px-4 py-8 text-center text-sm text-erp-muted">
          {dict.pages.selectFiscalYear}
        </p>
      )}
    </section>
  );
}

export default function FiscalYearsPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('org:fiscal:manage');

  const config = useMemo<ResourceCrudConfig<FiscalYearRow>>(
    () => ({
      title: dict.pages.fiscalYears,
      listPath: '/org/fiscal-years',
      columns: [
        codeColumn<FiscalYearRow>(dict),
        nameColumn<FiscalYearRow>(locale, dict),
        { key: 'startDate', header: dict.pages.startDate, render: (r) => r.startDate.slice(0, 10) },
        { key: 'endDate', header: dict.pages.endDate, render: (r) => r.endDate.slice(0, 10) },
        {
          key: 'isClosed',
          header: dict.common.status,
          render: (r) => <StatusBadge status={r.isClosed ? 'CLOSED' : 'OPEN'} dict={dict} />,
        },
      ],
      fields: fiscalYearFields(dict),
      createPath: '/org/fiscal-years',
      canCreate: canManage,
      canEdit: false,
    }),
    [locale, dict, canManage],
  );

  return (
    <div>
      <ResourceCrudPage<FiscalYearRow> locale={locale} dict={dict} config={config} />
      <FiscalPeriodsPanel locale={locale} dict={dict} canManage={canManage} />
    </div>
  );
}
