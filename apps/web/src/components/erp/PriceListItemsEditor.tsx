'use client';

import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { extractItems } from '@/lib/resource-form';
import { getDirection, pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { useApiQuery } from '@/lib/use-api-query';
import { inputClass, secondaryButtonClass } from './Feedback';

export interface PriceListItemDraft {
  key: string;
  itemId: string;
  uomId: string;
  minQty: string;
  unitPrice: string;
  validFrom: string;
  validTo: string;
}

interface LookupRow {
  id: string;
  sku?: string;
  code?: string;
  nameEn: string;
  nameAr: string;
}

let draftCounter = 0;
function nextKey(): string {
  draftCounter += 1;
  return `pli-${draftCounter}`;
}

export function draftsFromRecord(items: unknown): PriceListItemDraft[] {
  return extractItems<Record<string, unknown>>(items).map((row) => ({
    key: String(row.id ?? nextKey()),
    itemId: String(row.itemId ?? ''),
    uomId: String(row.uomId ?? ''),
    minQty: String(row.minQty ?? '1.000000'),
    unitPrice: String(row.unitPrice ?? '0.0000'),
    validFrom: typeof row.validFrom === 'string' ? row.validFrom.slice(0, 10) : '',
    validTo: typeof row.validTo === 'string' ? row.validTo.slice(0, 10) : '',
  }));
}

/** API body items: skips incomplete rows; dates become null when empty. */
export function draftsToPayload(drafts: ReadonlyArray<PriceListItemDraft>): Array<Record<string, unknown>> {
  return drafts
    .filter((d) => d.itemId !== '' && d.uomId !== '')
    .map((d) => ({
      itemId: d.itemId,
      uomId: d.uomId,
      minQty: d.minQty.trim() === '' ? '1.000000' : d.minQty.trim(),
      unitPrice: d.unitPrice.trim() === '' ? '0.0000' : d.unitPrice.trim(),
      validFrom: d.validFrom === '' ? null : d.validFrom,
      validTo: d.validTo === '' ? null : d.validTo,
    }));
}

export function PriceListItemsEditor({
  locale,
  dict,
  initial,
  readOnly,
  onChange,
}: {
  locale: Locale;
  dict: ErpDictionary;
  initial: unknown;
  readOnly: boolean;
  onChange: (drafts: PriceListItemDraft[]) => void;
}) {
  const [drafts, setDrafts] = useState<PriceListItemDraft[]>(() => draftsFromRecord(initial));
  const items = useApiQuery<unknown>('/master-data/items?pageSize=200');
  const uoms = useApiQuery<LookupRow[]>('/master-data/uoms');
  const itemRows = useMemo(() => extractItems<LookupRow>(items.data), [items.data]);
  const uomRows = uoms.data ?? [];
  const dir = getDirection(locale);

  const update = (next: PriceListItemDraft[]) => {
    setDrafts(next);
    onChange(next);
  };
  const patch = (key: string, partial: Partial<PriceListItemDraft>) =>
    update(drafts.map((d) => (d.key === key ? { ...d, ...partial } : d)));

  return (
    <section dir={dir} className="rounded-xl border border-erp-border bg-erp-surface shadow-sm">
      <div className="flex items-center justify-between border-b border-erp-border px-4 py-3">
        <h2 className="text-sm font-semibold text-erp-ink">{dict.pages.priceListItems}</h2>
        {!readOnly ? (
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() =>
              update([
                ...drafts,
                { key: nextKey(), itemId: '', uomId: '', minQty: '1.000000', unitPrice: '0.0000', validFrom: '', validTo: '' },
              ])
            }
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {dict.actions.addLine}
          </button>
        ) : null}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-erp-border text-sm">
          <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
            <tr>
              <th className="px-3 py-2 text-start">{dict.fields.item}</th>
              <th className="px-3 py-2 text-start">{dict.fields.uom}</th>
              <th className="px-3 py-2 text-end">{dict.pages.minQty}</th>
              <th className="px-3 py-2 text-end">{dict.fields.unitPrice}</th>
              <th className="px-3 py-2 text-start">{dict.pages.validFrom}</th>
              <th className="px-3 py-2 text-start">{dict.pages.validTo}</th>
              {!readOnly ? <th className="px-3 py-2" /> : null}
            </tr>
          </thead>
          <tbody className="divide-y divide-erp-border">
            {drafts.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-erp-muted">
                  {dict.common.noData}
                </td>
              </tr>
            ) : (
              drafts.map((d) => (
                <tr key={d.key}>
                  <td className="px-3 py-2">
                    <select
                      aria-label={dict.fields.item}
                      value={d.itemId}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { itemId: e.target.value })}
                      className={inputClass}
                    >
                      <option value="">{dict.pages.select}</option>
                      {itemRows.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku} — {pickLocalized(locale, it.nameEn, it.nameAr)}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={dict.fields.uom}
                      value={d.uomId}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { uomId: e.target.value })}
                      className={inputClass}
                    >
                      <option value="">{dict.pages.select}</option>
                      {uomRows.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.code}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={dict.pages.minQty}
                      dir="ltr"
                      inputMode="decimal"
                      value={d.minQty}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { minQty: e.target.value })}
                      className={`${inputClass} text-end`}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      aria-label={dict.fields.unitPrice}
                      dir="ltr"
                      inputMode="decimal"
                      value={d.unitPrice}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { unitPrice: e.target.value })}
                      className={`${inputClass} text-end`}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="date"
                      dir="ltr"
                      aria-label={dict.pages.validFrom}
                      value={d.validFrom}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { validFrom: e.target.value })}
                      className={inputClass}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="date"
                      dir="ltr"
                      aria-label={dict.pages.validTo}
                      value={d.validTo}
                      disabled={readOnly}
                      onChange={(e) => patch(d.key, { validTo: e.target.value })}
                      className={inputClass}
                    />
                  </td>
                  {!readOnly ? (
                    <td className="px-3 py-2 text-end">
                      <button
                        type="button"
                        aria-label={dict.actions.removeLine}
                        onClick={() => update(drafts.filter((x) => x.key !== d.key))}
                        className="rounded-md p-1.5 text-rose-600 hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </td>
                  ) : null}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
