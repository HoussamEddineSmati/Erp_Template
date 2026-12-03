'use client';

import { useMemo, useState } from 'react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { ErrorAlert, PageHeader, inputClass } from '@/components/erp/Feedback';
import { buildQuery, formatMoneyOrDash, formatQty } from '@/lib/format';
import { pickLocalized } from '@/lib/i18n';
import { extractItems } from '@/lib/resource-form';
import { useApiQuery } from '@/lib/use-api-query';
import { LOOKUP_LIMIT, useLookupRows, type ItemRow, type NamedRow } from '@/lib/use-lookups';
import { useLocaleBundle } from '@/lib/use-locale';

interface LedgerRow {
  id: string;
  warehouseId: string;
  itemId: string;
  voucherType: string;
  voucherNumber: string;
  postingDate: string;
  qtyDelta: string;
  unitCost: string;
  balanceQty: string;
  balanceValue: string;
  isReversal: boolean;
}

const PAGE_SIZE = 25;

export default function StockLedgerPage() {
  const { locale, dict } = useLocaleBundle();
  const [page, setPage] = useState(1);
  const [warehouseId, setWarehouseId] = useState('');
  const [itemId, setItemId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const warehouses = useLookupRows<NamedRow>('/inventory/warehouses');
  const items = useLookupRows<ItemRow>(`/master-data/items?${LOOKUP_LIMIT}`);
  const ledger = useApiQuery<unknown>(
    `/inventory/ledger${buildQuery({ page, pageSize: PAGE_SIZE, warehouseId, itemId, from, to })}`,
    { fallbackError: dict.pages.loadFailed },
  );

  const rows = useMemo(() => extractItems<LedgerRow>(ledger.data), [ledger.data]);
  const total =
    ledger.data !== null && typeof ledger.data === 'object' && 'total' in ledger.data
      ? Number((ledger.data as { total: unknown }).total) || rows.length
      : rows.length;

  const warehouseName = (id: string) => {
    const w = warehouses.rows.find((x) => x.id === id);
    return w ? (w.code ?? pickLocalized(locale, w.nameEn, w.nameAr)) : id;
  };
  const itemName = (id: string) => {
    const it = items.rows.find((x) => x.id === id);
    return it ? `${it.sku} — ${pickLocalized(locale, it.nameEn, it.nameAr)}` : id;
  };

  const columns: ErpColumn<LedgerRow>[] = [
    { key: 'postingDate', header: dict.fields.postingDate, render: (r) => r.postingDate.slice(0, 10) },
    { key: 'voucherType', header: dict.pages.voucherType, render: (r) => r.voucherType },
    {
      key: 'voucherNumber',
      header: dict.pages.voucherNumber,
      render: (r) => <span className="font-mono text-xs">{r.voucherNumber}</span>,
    },
    { key: 'item', header: dict.fields.item, render: (r) => itemName(r.itemId) },
    { key: 'warehouse', header: dict.fields.warehouse, render: (r) => warehouseName(r.warehouseId) },
    { key: 'qtyDelta', header: dict.pages.qtyDelta, numeric: true, render: (r) => formatQty(r.qtyDelta) },
    { key: 'unitCost', header: dict.fields.unitCost, numeric: true, render: (r) => formatMoneyOrDash(r.unitCost, locale) },
    { key: 'balanceQty', header: dict.pages.balanceQty, numeric: true, render: (r) => formatQty(r.balanceQty) },
    {
      key: 'balanceValue',
      header: dict.pages.balanceValue,
      numeric: true,
      render: (r) => formatMoneyOrDash(r.balanceValue, locale),
    },
    {
      key: 'isReversal',
      header: dict.statuses.REVERSED,
      render: (r) => (r.isReversal ? dict.common.yes : dict.common.no),
    },
  ];

  const resetPage = () => setPage(1);

  return (
    <div>
      <PageHeader title={dict.nav.stockLedger} />
      <div className="space-y-4">
        {ledger.error ? <ErrorAlert message={ledger.error} dict={dict} onRetry={ledger.refetch} /> : null}
        <ErpDataTable<LedgerRow>
          locale={locale}
          dict={dict}
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.id}
          loading={ledger.loading}
          page={page}
          pageSize={PAGE_SIZE}
          totalRows={total}
          onPageChange={setPage}
          toolbarActions={
            <>
              <label className="sr-only" htmlFor="led-warehouse">
                {dict.fields.warehouse}
              </label>
              <select
                id="led-warehouse"
                value={warehouseId}
                onChange={(e) => {
                  setWarehouseId(e.target.value);
                  resetPage();
                }}
                className={`${inputClass} !w-auto`}
              >
                <option value="">{dict.pages.allWarehouses}</option>
                {warehouses.rows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {pickLocalized(locale, w.nameEn, w.nameAr)}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="led-item">
                {dict.fields.item}
              </label>
              <select
                id="led-item"
                value={itemId}
                onChange={(e) => {
                  setItemId(e.target.value);
                  resetPage();
                }}
                className={`${inputClass} !w-auto max-w-[16rem]`}
              >
                <option value="">{dict.pages.select}</option>
                {items.rows.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.sku} — {pickLocalized(locale, it.nameEn, it.nameAr)}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                {dict.pages.dateFrom}
                <input
                  type="date"
                  dir="ltr"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    resetPage();
                  }}
                  className={`${inputClass} !w-auto`}
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-sm text-slate-700">
                {dict.pages.dateTo}
                <input
                  type="date"
                  dir="ltr"
                  value={to}
                  onChange={(e) => {
                    setTo(e.target.value);
                    resetPage();
                  }}
                  className={`${inputClass} !w-auto`}
                />
              </label>
            </>
          }
        />
      </div>
    </div>
  );
}
