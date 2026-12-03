'use client';

import { useMemo, useState } from 'react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { ErrorAlert, PageHeader, inputClass } from '@/components/erp/Feedback';
import { buildQuery, formatMoneyOrDash, formatQty } from '@/lib/format';
import { pickLocalized } from '@/lib/i18n';
import { LOOKUP_LIMIT, useLookupRows, type ItemRow, type NamedRow } from '@/lib/use-lookups';
import { useLocaleBundle } from '@/lib/use-locale';
import { useApiQuery } from '@/lib/use-api-query';
import { extractItems } from '@/lib/resource-form';

interface BalanceRow {
  id: string;
  warehouseId: string;
  itemId: string;
  qtyOnHand: string;
  avgUnitCost: string;
  totalValue: string;
}

export default function StockBalancesPage() {
  const { locale, dict } = useLocaleBundle();
  const [warehouseId, setWarehouseId] = useState('');
  const [itemId, setItemId] = useState('');

  const warehouses = useLookupRows<NamedRow>('/inventory/warehouses');
  const items = useLookupRows<ItemRow>(`/master-data/items?${LOOKUP_LIMIT}`);
  const balances = useApiQuery<unknown>(`/inventory/balances${buildQuery({ warehouseId, itemId })}`, {
    fallbackError: dict.pages.loadFailed,
  });

  const rows = useMemo(() => extractItems<BalanceRow>(balances.data), [balances.data]);
  const warehouseName = (id: string) => {
    const w = warehouses.rows.find((x) => x.id === id);
    return w ? `${w.code ?? ''} ${pickLocalized(locale, w.nameEn, w.nameAr)}`.trim() : id;
  };
  const itemName = (id: string) => {
    const it = items.rows.find((x) => x.id === id);
    return it ? `${it.sku} — ${pickLocalized(locale, it.nameEn, it.nameAr)}` : id;
  };

  const columns: ErpColumn<BalanceRow>[] = [
    { key: 'item', header: dict.fields.item, render: (r) => itemName(r.itemId) },
    { key: 'warehouse', header: dict.fields.warehouse, render: (r) => warehouseName(r.warehouseId) },
    { key: 'qtyOnHand', header: dict.pages.qtyOnHand, numeric: true, render: (r) => formatQty(r.qtyOnHand) },
    {
      key: 'avgUnitCost',
      header: dict.pages.avgCost,
      numeric: true,
      render: (r) => formatMoneyOrDash(r.avgUnitCost, locale),
    },
    {
      key: 'totalValue',
      header: dict.pages.totalValue,
      numeric: true,
      render: (r) => formatMoneyOrDash(r.totalValue, locale),
    },
  ];

  return (
    <div>
      <PageHeader title={dict.nav.stockBalances} />
      <div className="space-y-4">
        {balances.error ? <ErrorAlert message={balances.error} dict={dict} onRetry={balances.refetch} /> : null}
        <ErpDataTable<BalanceRow>
          locale={locale}
          dict={dict}
          columns={columns}
          rows={rows}
          getRowKey={(r) => r.id}
          loading={balances.loading}
          toolbarActions={
            <>
              <label className="sr-only" htmlFor="bal-warehouse">
                {dict.fields.warehouse}
              </label>
              <select
                id="bal-warehouse"
                value={warehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className={`${inputClass} !w-auto`}
              >
                <option value="">{dict.pages.allWarehouses}</option>
                {warehouses.rows.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.code} — {pickLocalized(locale, w.nameEn, w.nameAr)}
                  </option>
                ))}
              </select>
              <label className="sr-only" htmlFor="bal-item">
                {dict.fields.item}
              </label>
              <select
                id="bal-item"
                value={itemId}
                onChange={(e) => setItemId(e.target.value)}
                className={`${inputClass} !w-auto max-w-[16rem]`}
              >
                <option value="">{dict.pages.select}</option>
                {items.rows.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.sku} — {pickLocalized(locale, it.nameEn, it.nameAr)}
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
