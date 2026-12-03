'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  ErrorAlert,
  PageHeader,
  SuccessNote,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/components/erp/Feedback';
import { apiPost } from '@/lib/api-client';
import { todayIso } from '@/lib/format';
import {
  buildAdjustmentPayload,
  buildTransferPayload,
  type InventoryPayloadError,
  type StockLineDraft,
} from '@/lib/inventory-forms';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { getErrorMessage } from '@/lib/use-api-query';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';
import { LOOKUP_LIMIT, useLookupRows, type ItemRow, type NamedRow } from '@/lib/use-lookups';

type Mode = 'adjustment' | 'transfer';

let lineSeq = 0;
function newLine(): StockLineDraft {
  lineSeq += 1;
  return { key: `sl-${lineSeq}`, itemId: '', qty: '', unitCost: '' };
}

function errorMessage(dict: ErpDictionary, error: InventoryPayloadError): string {
  switch (error) {
    case 'lines':
      return dict.pages.linesRequired;
    case 'sameWarehouse':
      return dict.pages.sameWarehouse;
    default:
      return dict.validation.required;
  }
}

function WarehouseSelect({
  id,
  label,
  value,
  onChange,
  warehouses,
  locale,
  dict,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  warehouses: NamedRow[];
  locale: Locale;
  dict: ErpDictionary;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputClass} mt-1`}>
        <option value="">{dict.pages.select}</option>
        {warehouses.map((w) => (
          <option key={w.id} value={w.id}>
            {w.code} — {pickLocalized(locale, w.nameEn, w.nameAr)}
          </option>
        ))}
      </select>
    </div>
  );
}

export default function StockAdjustmentsPage() {
  const { locale, dict } = useLocaleBundle();
  const canAdjust = useHasPermission('inventory:ledger:adjust');
  const canTransfer = useHasPermission('inventory:ledger:transfer');

  const warehouses = useLookupRows<NamedRow>('/inventory/warehouses');
  const items = useLookupRows<ItemRow>(`/master-data/items?${LOOKUP_LIMIT}`);

  const [mode, setMode] = useState<Mode>('adjustment');
  const [warehouseId, setWarehouseId] = useState('');
  const [toWarehouseId, setToWarehouseId] = useState('');
  const [postingDate, setPostingDate] = useState(() => todayIso());
  const [reason, setReason] = useState('');
  const [lines, setLines] = useState<StockLineDraft[]>(() => [newLine()]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const patchLine = (key: string, patch: Partial<StockLineDraft>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const handleSubmit = async () => {
    setError(null);
    setNotice(null);
    const result =
      mode === 'adjustment'
        ? buildAdjustmentPayload({ warehouseId, postingDate, reason, lines })
        : buildTransferPayload({
            fromWarehouseId: warehouseId,
            toWarehouseId,
            postingDate,
            notes: reason,
            lines,
          });
    if (!result.ok) {
      setError(errorMessage(dict, result.error));
      return;
    }
    setSubmitting(true);
    try {
      await apiPost(mode === 'adjustment' ? '/inventory/adjustments' : '/inventory/transfers', result.payload);
      setNotice(mode === 'adjustment' ? dict.pages.adjustmentPosted : dict.pages.transferPosted);
      setLines([newLine()]);
      setReason('');
    } catch (err) {
      setError(getErrorMessage(err, dict.pages.actionFailed));
    } finally {
      setSubmitting(false);
    }
  };

  const tabClass = (active: boolean) =>
    `rounded-lg px-4 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary ${
      active ? 'bg-erp-primary text-white' : 'border border-erp-border bg-erp-surface text-slate-700 hover:bg-slate-50'
    }`;

  return (
    <div>
      <PageHeader title={dict.nav.stockAdjustments} subtitle={mode === 'adjustment' ? dict.pages.qtyDeltaHint : undefined} />

      <div role="tablist" aria-label={dict.nav.stockAdjustments} className="mb-4 flex gap-2">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'adjustment'}
          onClick={() => setMode('adjustment')}
          className={tabClass(mode === 'adjustment')}
        >
          {dict.pages.adjustmentTab}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'transfer'}
          onClick={() => setMode('transfer')}
          className={tabClass(mode === 'transfer')}
        >
          {dict.pages.transferTab}
        </button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        noValidate
        className="space-y-5 rounded-xl border border-erp-border bg-erp-surface p-5 shadow-sm"
      >
        {error ? <ErrorAlert message={error} dict={dict} /> : null}
        {notice ? <SuccessNote message={notice} /> : null}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <WarehouseSelect
            id="inv-from"
            label={mode === 'adjustment' ? dict.fields.warehouse : dict.pages.fromWarehouse}
            value={warehouseId}
            onChange={setWarehouseId}
            warehouses={warehouses.rows}
            locale={locale}
            dict={dict}
          />
          {mode === 'transfer' ? (
            <WarehouseSelect
              id="inv-to"
              label={dict.pages.toWarehouse}
              value={toWarehouseId}
              onChange={setToWarehouseId}
              warehouses={warehouses.rows}
              locale={locale}
              dict={dict}
            />
          ) : null}
          <div>
            <label htmlFor="inv-date" className="block text-sm font-medium text-slate-700">
              {dict.fields.postingDate}
            </label>
            <input
              id="inv-date"
              type="date"
              dir="ltr"
              value={postingDate}
              onChange={(e) => setPostingDate(e.target.value)}
              className={`${inputClass} mt-1`}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label htmlFor="inv-reason" className="block text-sm font-medium text-slate-700">
              {mode === 'adjustment' ? dict.pages.reason : dict.fields.notes}
            </label>
            <input
              id="inv-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className={`${inputClass} mt-1`}
            />
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-erp-border">
          <table className="min-w-full divide-y divide-erp-border text-sm">
            <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
              <tr>
                <th className="px-3 py-2 text-start">{dict.fields.item}</th>
                <th className="px-3 py-2 text-end">{mode === 'adjustment' ? dict.pages.qtyDelta : dict.fields.qty}</th>
                {mode === 'adjustment' ? <th className="px-3 py-2 text-end">{dict.fields.unitCost}</th> : null}
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody className="divide-y divide-erp-border">
              {lines.map((line) => (
                <tr key={line.key}>
                  <td className="px-3 py-2">
                    <select
                      aria-label={dict.fields.item}
                      value={line.itemId}
                      onChange={(e) => patchLine(line.key, { itemId: e.target.value })}
                      className={inputClass}
                    >
                      <option value="">{dict.pages.select}</option>
                      {items.rows.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku} — {pickLocalized(locale, it.nameEn, it.nameAr)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={dict.fields.qty}
                      dir="ltr"
                      inputMode="decimal"
                      value={line.qty}
                      onChange={(e) => patchLine(line.key, { qty: e.target.value })}
                      className={`${inputClass} text-end`}
                    />
                  </td>
                  {mode === 'adjustment' ? (
                    <td className="px-3 py-2">
                      <input
                        aria-label={dict.fields.unitCost}
                        dir="ltr"
                        inputMode="decimal"
                        value={line.unitCost}
                        onChange={(e) => patchLine(line.key, { unitCost: e.target.value })}
                        className={`${inputClass} text-end`}
                      />
                    </td>
                  ) : null}
                  <td className="px-3 py-2 text-end">
                    <button
                      type="button"
                      aria-label={dict.actions.removeLine}
                      disabled={lines.length <= 1}
                      onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                      className="rounded-md p-1.5 text-rose-600 hover:bg-rose-50 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between">
          <button type="button" onClick={() => setLines((prev) => [...prev, newLine()])} className={secondaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {dict.actions.addLine}
          </button>
          <button
            type="submit"
            disabled={submitting || (mode === 'adjustment' ? !canAdjust : !canTransfer)}
            className={primaryButtonClass}
          >
            {dict.actions.post}
          </button>
        </div>
      </form>
    </div>
  );
}
