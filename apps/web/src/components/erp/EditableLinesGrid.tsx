'use client';

import { Fragment } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  calculateDocumentTotals,
  calculateLineAmounts,
  roundMoney,
  toDecimal,
  type DocumentTotalsResult,
} from '@erp/shared/money';
import {
  formatMoneyDisplay,
  getDirection,
  pickLocalized,
  type ErpDictionary,
  type Locale,
} from '@/lib/i18n';

export interface EditableLineTaxOption {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  ratePercent: string;
}

export interface EditableLineItemOption {
  id: string;
  sku: string;
  nameEn: string;
  nameAr: string;
  defaultUomId?: string;
  defaultPrice?: string;
  defaultTaxId?: string | null;
}

export interface EditableLineUomOption {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
}

export interface EditableDocumentLine {
  key: string;
  itemId: string;
  uomId: string;
  description: string;
  qty: string;
  unitPrice: string;
  discountAmount: string;
  taxId: string | null;
  taxRatePercent: string;
  lineSubtotal: string;
  taxableAmount: string;
  taxAmount: string;
  lineTotal: string;
  error?: string;
}

export interface EditableLinesGridProps {
  locale: Locale;
  dict: ErpDictionary;
  lines: ReadonlyArray<EditableDocumentLine>;
  onChange: (nextLines: EditableDocumentLine[], totals: DocumentTotalsResult) => void;
  items: ReadonlyArray<EditableLineItemOption>;
  uoms: ReadonlyArray<EditableLineUomOption>;
  taxRates: ReadonlyArray<EditableLineTaxOption>;
  currencyCode?: string;
  readOnly?: boolean;
  minLines?: number;
}

function parseNonNegativeDecimal(
  raw: string | undefined,
): ReturnType<typeof toDecimal> | null {
  const trimmed = (raw ?? '').trim();
  const normalized = trimmed === '' ? '0' : trimmed;
  try {
    const parsed = toDecimal(normalized);
    return parsed.lt(0) ? null : parsed;
  } catch {
    return null;
  }
}

interface LineValidationState {
  qtyInvalid: boolean;
  unitPriceInvalid: boolean;
  discountInvalid: boolean;
  taxRateInvalid: boolean;
}

function inspectLineValidation(
  line: Pick<
    EditableDocumentLine,
    'qty' | 'unitPrice' | 'discountAmount' | 'taxRatePercent'
  >,
): LineValidationState {
  const dQty = parseNonNegativeDecimal(line.qty);
  const dUnitPrice = parseNonNegativeDecimal(line.unitPrice);
  const dDiscount = parseNonNegativeDecimal(line.discountAmount);
  const dTaxRate = parseNonNegativeDecimal(line.taxRatePercent);

  let discountExceedsSubtotal = false;
  if (dQty !== null && dUnitPrice !== null && dDiscount !== null) {
    const dSubtotal = toDecimal(roundMoney(dQty.mul(dUnitPrice)));
    discountExceedsSubtotal = dDiscount.gt(dSubtotal);
  }

  return {
    qtyInvalid: dQty === null,
    unitPriceInvalid: dUnitPrice === null,
    discountInvalid: dDiscount === null || discountExceedsSubtotal,
    taxRateInvalid: dTaxRate === null,
  };
}

export function recomputeLine(
  line: Omit<
    EditableDocumentLine,
    'lineSubtotal' | 'taxableAmount' | 'taxAmount' | 'lineTotal'
  >,
): { line: EditableDocumentLine; error?: string } {
  const { error: _prevError, ...cleanLine } = line as EditableDocumentLine;
  try {
    const computed = calculateLineAmounts({
      qty: cleanLine.qty.trim() === '' ? '0' : cleanLine.qty,
      unitPrice: cleanLine.unitPrice.trim() === '' ? '0' : cleanLine.unitPrice,
      discountAmount:
        cleanLine.discountAmount.trim() === '' ? '0' : cleanLine.discountAmount,
      taxRatePercent:
        cleanLine.taxRatePercent.trim() === '' ? '0' : cleanLine.taxRatePercent,
    });

    return {
      line: {
        ...cleanLine,
        lineSubtotal: computed.lineSubtotal,
        taxableAmount: computed.taxableAmount,
        taxAmount: computed.taxAmount,
        lineTotal: computed.lineTotal,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid line values';
    return {
      line: {
        ...cleanLine,
        lineSubtotal: '0.0000',
        taxableAmount: '0.0000',
        taxAmount: '0.0000',
        lineTotal: '0.0000',
        error: message,
      },
      error: message,
    };
  }
}

export function computeGridTotals(
  lines: ReadonlyArray<EditableDocumentLine>,
): DocumentTotalsResult {
  const safeLines = lines.map((line) => {
    if (line.error) {
      return {
        lineSubtotal: '0',
        discountAmount: '0',
        taxableAmount: '0',
        taxAmount: '0',
        lineTotal: '0',
      };
    }

    const dSubtotal = parseNonNegativeDecimal(line.lineSubtotal);
    const dDiscount = parseNonNegativeDecimal(line.discountAmount);
    const dTaxable = parseNonNegativeDecimal(line.taxableAmount);
    const dTax = parseNonNegativeDecimal(line.taxAmount);
    const dTotal = parseNonNegativeDecimal(line.lineTotal);
    const { error: computedError } = recomputeLine(line);

    if (
      computedError ||
      dSubtotal === null ||
      dDiscount === null ||
      dTaxable === null ||
      dTax === null ||
      dTotal === null ||
      dDiscount.gt(dSubtotal)
    ) {
      return {
        lineSubtotal: '0',
        discountAmount: '0',
        taxableAmount: '0',
        taxAmount: '0',
        lineTotal: '0',
      };
    }

    return {
      lineSubtotal: line.lineSubtotal,
      discountAmount: line.discountAmount.trim() === '' ? '0' : line.discountAmount,
      taxableAmount: line.taxableAmount,
      taxAmount: line.taxAmount,
      lineTotal: line.lineTotal,
    };
  });

  return calculateDocumentTotals(safeLines);
}

export function createEmptyLine(
  key: string,
  defaultTaxRate?: EditableLineTaxOption,
): EditableDocumentLine {
  return recomputeLine({
    key,
    itemId: '',
    uomId: '',
    description: '',
    qty: '1',
    unitPrice: '0.0000',
    discountAmount: '0.0000',
    taxId: defaultTaxRate?.id ?? null,
    taxRatePercent: defaultTaxRate?.ratePercent ?? '0',
  }).line;
}

export function EditableLinesGrid({
  locale,
  dict,
  lines,
  onChange,
  items,
  uoms,
  taxRates,
  currencyCode = 'SAR',
  readOnly = false,
  minLines = 1,
}: EditableLinesGridProps) {
  const dir = getDirection(locale);
  const totals = computeGridTotals(lines);

  const emitChange = (nextLines: EditableDocumentLine[]) => {
    onChange(nextLines, computeGridTotals(nextLines));
  };

  const handleFieldChange = (
    index: number,
    patch: Partial<
      Omit<
        EditableDocumentLine,
        'lineSubtotal' | 'taxableAmount' | 'taxAmount' | 'lineTotal'
      >
    >,
  ) => {
    const current = lines[index];
    if (!current) {
      return;
    }

    const updated = {
      ...current,
      ...patch,
    };

    const { line: recomputed } = recomputeLine(updated);
    const nextLines = lines.map((item, idx) => (idx === index ? recomputed : item));
    emitChange(nextLines);
  };

  const handleItemSelect = (index: number, itemId: string) => {
    const selected = items.find((it) => it.id === itemId);
    if (!selected) {
      handleFieldChange(index, { itemId });
      return;
    }

    const matchedTax = selected.defaultTaxId
      ? taxRates.find((t) => t.id === selected.defaultTaxId)
      : undefined;

    handleFieldChange(index, {
      itemId: selected.id,
      uomId: selected.defaultUomId ?? lines[index]?.uomId ?? '',
      unitPrice: selected.defaultPrice ?? lines[index]?.unitPrice ?? '0.0000',
      description: pickLocalized(locale, selected.nameEn, selected.nameAr),
      taxId: matchedTax ? matchedTax.id : lines[index]?.taxId ?? null,
      taxRatePercent: matchedTax
        ? matchedTax.ratePercent
        : lines[index]?.taxRatePercent ?? '0',
    });
  };

  const handleTaxSelect = (index: number, taxId: string) => {
    const selectedTax = taxRates.find((t) => t.id === taxId);
    handleFieldChange(index, {
      taxId: selectedTax ? selectedTax.id : null,
      taxRatePercent: selectedTax ? selectedTax.ratePercent : '0',
    });
  };

  const handleAddLine = () => {
    const newKey = `line-${Date.now()}-${lines.length + 1}`;
    const defaultTax = taxRates[0];
    const nextLines = [...lines, createEmptyLine(newKey, defaultTax)];
    emitChange(nextLines);
  };

  const handleRemoveLine = (index: number) => {
    if (lines.length <= minLines) {
      return;
    }
    const nextLines = lines.filter((_, idx) => idx !== index);
    emitChange(nextLines);
  };

  return (
    <div
      dir={dir}
      className="rounded-xl border border-erp-border bg-erp-surface shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-erp-border px-4 py-3">
        <h2 className="text-sm font-semibold text-erp-ink">{dict.common.lines}</h2>
        {!readOnly ? (
          <button
            type="button"
            onClick={handleAddLine}
            className="inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-xs font-semibold text-erp-primary hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{dict.actions.addLine}</span>
          </button>
        ) : null}
      </div>

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-erp-border text-sm">
          <thead className="bg-slate-50">
            <tr>
              <th scope="col" className="px-3 py-2.5 text-start text-xs font-semibold text-slate-600">
                {dict.fields.item}
              </th>
              <th scope="col" className="px-3 py-2.5 text-start text-xs font-semibold text-slate-600">
                {dict.fields.uom}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                {dict.fields.qty}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                {dict.fields.unitPrice}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                {dict.fields.discount}
              </th>
              <th scope="col" className="px-3 py-2.5 text-start text-xs font-semibold text-slate-600">
                {dict.fields.tax}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                {dict.print.taxAmount}
              </th>
              <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                {dict.print.lineTotal}
              </th>
              {!readOnly ? (
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-600">
                  <span className="sr-only">{dict.actions.removeLine}</span>
                </th>
              ) : null}
            </tr>
          </thead>

          <tbody className="divide-y divide-erp-border">
            {lines.map((line, index) => {
              const rowError = line.error ?? recomputeLine(line).error;
              const validationState = inspectLineValidation(line);
              const errorId = `erp-line-error-${line.key}-${index}`;

              return (
                <Fragment key={line.key}>
                  <tr className="align-top">
                    <td className="min-w-[180px] px-3 py-2.5">
                      <select
                        disabled={readOnly}
                        value={line.itemId}
                        aria-label={`${dict.fields.item} ${index + 1}`}
                        onChange={(e) => handleItemSelect(index, e.target.value)}
                        className="w-full rounded-md border border-erp-border bg-erp-surface px-2.5 py-1.5 text-sm text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                      >
                        <option value="">{dict.fields.item}…</option>
                        {items.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.sku} — {pickLocalized(locale, item.nameEn, item.nameAr)}
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="min-w-[110px] px-3 py-2.5">
                      <select
                        disabled={readOnly}
                        value={line.uomId}
                        aria-label={`${dict.fields.uom} ${index + 1}`}
                        onChange={(e) => handleFieldChange(index, { uomId: e.target.value })}
                        className="w-full rounded-md border border-erp-border bg-erp-surface px-2 py-1.5 text-sm text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                      >
                        <option value="">{dict.fields.uom}…</option>
                        {uoms.map((uom) => (
                          <option key={uom.id} value={uom.id}>
                            {uom.code} ({pickLocalized(locale, uom.nameEn, uom.nameAr)})
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="w-28 px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        disabled={readOnly}
                        value={line.qty}
                        aria-label={`${dict.fields.qty} ${index + 1}`}
                        aria-invalid={validationState.qtyInvalid || undefined}
                        aria-describedby={rowError ? errorId : undefined}
                        onChange={(e) => handleFieldChange(index, { qty: e.target.value })}
                        className={`w-full rounded-md border bg-erp-surface px-2.5 py-1.5 text-end font-mono text-sm tabular-nums text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 ${
                          validationState.qtyInvalid
                            ? 'border-rose-500 focus-visible:ring-rose-500'
                            : 'border-erp-border focus-visible:ring-erp-primary'
                        }`}
                      />
                    </td>

                    <td className="w-32 px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        disabled={readOnly}
                        value={line.unitPrice}
                        aria-label={`${dict.fields.unitPrice} ${index + 1}`}
                        aria-invalid={validationState.unitPriceInvalid || undefined}
                        aria-describedby={rowError ? errorId : undefined}
                        onChange={(e) =>
                          handleFieldChange(index, { unitPrice: e.target.value })
                        }
                        className={`w-full rounded-md border bg-erp-surface px-2.5 py-1.5 text-end font-mono text-sm tabular-nums text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 ${
                          validationState.unitPriceInvalid
                            ? 'border-rose-500 focus-visible:ring-rose-500'
                            : 'border-erp-border focus-visible:ring-erp-primary'
                        }`}
                      />
                    </td>

                    <td className="w-28 px-3 py-2.5">
                      <input
                        type="text"
                        inputMode="decimal"
                        disabled={readOnly}
                        value={line.discountAmount}
                        aria-label={`${dict.fields.discount} ${index + 1}`}
                        aria-invalid={validationState.discountInvalid || undefined}
                        aria-describedby={rowError ? errorId : undefined}
                        onChange={(e) =>
                          handleFieldChange(index, { discountAmount: e.target.value })
                        }
                        className={`w-full rounded-md border bg-erp-surface px-2.5 py-1.5 text-end font-mono text-sm tabular-nums text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 ${
                          validationState.discountInvalid
                            ? 'border-rose-500 focus-visible:ring-rose-500'
                            : 'border-erp-border focus-visible:ring-erp-primary'
                        }`}
                      />
                    </td>

                    <td className="min-w-[130px] px-3 py-2.5">
                      <select
                        disabled={readOnly}
                        value={line.taxId ?? ''}
                        aria-label={`${dict.fields.tax} ${index + 1}`}
                        aria-invalid={validationState.taxRateInvalid || undefined}
                        aria-describedby={rowError ? errorId : undefined}
                        onChange={(e) => handleTaxSelect(index, e.target.value)}
                        className={`w-full rounded-md border bg-erp-surface px-2 py-1.5 text-sm text-erp-ink disabled:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 ${
                          validationState.taxRateInvalid
                            ? 'border-rose-500 focus-visible:ring-rose-500'
                            : 'border-erp-border focus-visible:ring-erp-primary'
                        }`}
                      >
                        <option value="">0%</option>
                        {taxRates.map((tax) => (
                          <option key={tax.id} value={tax.id}>
                            {tax.code} ({pickLocalized(locale, tax.nameEn, tax.nameAr)})
                          </option>
                        ))}
                      </select>
                    </td>

                    <td className="whitespace-nowrap px-3 py-3 text-end font-mono text-sm tabular-nums text-slate-700">
                      {line.taxAmount}
                    </td>

                    <td className="whitespace-nowrap px-3 py-3 text-end font-mono text-sm font-semibold tabular-nums text-erp-ink">
                      {line.lineTotal}
                    </td>

                    {!readOnly ? (
                      <td className="px-3 py-2.5 text-end">
                        <button
                          type="button"
                          disabled={lines.length <= minLines}
                          onClick={() => handleRemoveLine(index)}
                          aria-label={dict.actions.removeLine}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </td>
                    ) : null}
                  </tr>
                  {rowError ? (
                    <tr className="bg-rose-50/70">
                      <td colSpan={readOnly ? 8 : 9} className="px-3 py-1.5 text-start">
                        <p id={errorId} role="alert" className="text-xs font-medium text-rose-700">
                          {rowError}
                        </p>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex flex-col items-end gap-1.5 border-t border-erp-border bg-slate-50/70 px-4 py-4 text-sm">
        <div className="flex w-full max-w-xs items-center justify-between">
          <span className="text-erp-muted">{dict.fields.subtotal}</span>
          <span className="font-mono tabular-nums text-erp-ink">
            {formatMoneyDisplay(totals.subtotal, locale, currencyCode)}
          </span>
        </div>
        <div className="flex w-full max-w-xs items-center justify-between">
          <span className="text-erp-muted">{dict.fields.discount}</span>
          <span className="font-mono tabular-nums text-erp-ink">
            {formatMoneyDisplay(totals.discountTotal, locale, currencyCode)}
          </span>
        </div>
        <div className="flex w-full max-w-xs items-center justify-between">
          <span className="text-erp-muted">{dict.fields.tax}</span>
          <span className="font-mono tabular-nums text-erp-ink">
            {formatMoneyDisplay(totals.taxTotal, locale, currencyCode)}
          </span>
        </div>
        <div className="mt-1 flex w-full max-w-xs items-center justify-between border-t border-erp-border pt-2 text-base font-bold">
          <span className="text-erp-ink">{dict.fields.grandTotal}</span>
          <span className="font-mono tabular-nums text-erp-primary">
            {formatMoneyDisplay(totals.grandTotal, locale, currencyCode)}
          </span>
        </div>
      </div>
    </div>
  );
}
