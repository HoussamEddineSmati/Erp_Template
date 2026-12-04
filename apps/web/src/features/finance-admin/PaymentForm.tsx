'use client';

import { useEffect, useMemo } from 'react';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import {
  allocationTotals,
  allocationsOverOpen,
  autoAllocate,
  effectivePaymentCurrency,
  filterDocsByCurrency,
  hasOpenBalance,
  pruneAllocations,
  openDocumentsPath,
  outstandingOf,
  toArray,
  toPagedResult,
  withQuery,
  type PaymentDraft,
  type PaymentDraftIssue,
} from './helpers';
import { useApiQuery, useFinance } from './hooks';
import type {
  BankCashAccount,
  OpenDocument,
  PartnerOption,
  PagedResult,
  PaymentMethod,
  PaymentType,
} from './types';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  LoadingBlock,
  inputClass,
  secondaryButtonClass,
} from './ui';

export interface PaymentFormProps {
  draft: PaymentDraft;
  onChange: (next: PaymentDraft) => void;
  readOnly: boolean;
  /** The payment type is fixed once the document exists. */
  lockType?: boolean;
  issues: ReadonlyArray<PaymentDraftIssue>;
  showIssues: boolean;
}

export function PaymentForm({ draft, onChange, readOnly, lockType, issues, showIssues }: PaymentFormProps) {
  const { locale, L } = useFinance();
  const isReceipt = draft.paymentType === 'RECEIPT';

  const partners = useApiQuery<PagedResult<PartnerOption>>(
    withQuery('/master-data/partners', { pageSize: 200, isActive: true }),
    L.loadFailed,
  );
  const accounts = useApiQuery<PagedResult<BankCashAccount>>(
    withQuery('/treasury/bank-cash-accounts', { pageSize: 200 }),
    L.loadFailed,
  );

  const target = openDocumentsPath(draft.paymentType);
  const openDocsPath =
    draft.partnerId === ''
      ? null
      : withQuery(target.path, {
          docType: target.docType,
          status: 'POSTED',
          partnerId: draft.partnerId,
          pageSize: 100,
        });
  const openDocs = useApiQuery<PagedResult<OpenDocument>>(openDocsPath, L.loadFailed);

  const partnerList = toPagedResult<PartnerOption>(partners.data).items.filter((p) =>
    isReceipt ? p.partnerType !== 'SUPPLIER' : p.partnerType !== 'CUSTOMER',
  );
  const accountList = toPagedResult<BankCashAccount>(accounts.data).items.filter(
    (a) => a.isActive || a.id === draft.bankCashAccountId,
  );
  const allocations = draft.allocations;
  const selectedAccount = accountList.find((a) => a.id === draft.bankCashAccountId);
  const paymentCurrency = effectivePaymentCurrency(draft.currencyCode, selectedAccount?.currencyCode);
  const docs = useMemo(
    () =>
      filterDocsByCurrency(
        toArray<OpenDocument>(openDocs.data).filter(
          (d) => hasOpenBalance(d) || (readOnly && allocations[d.id] !== undefined),
        ),
        readOnly ? '' : paymentCurrency,
      ),
    [openDocs.data, paymentCurrency, readOnly, allocations],
  );

  // Keep the account currency on the draft so a blank currency resolves identically in the payload.
  const accountCurrency = (selectedAccount?.currencyCode ?? '').trim().toUpperCase();
  useEffect(() => {
    if (!readOnly && (draft.accountCurrencyCode ?? '') !== accountCurrency) {
      onChange({ ...draft, accountCurrencyCode: accountCurrency });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountCurrency, readOnly]);

  // The API rejects allocations to documents in another currency: drop them when the currency changes.
  useEffect(() => {
    if (readOnly || openDocs.data === null || Object.keys(draft.allocations).length === 0) {
      return;
    }
    const pruned = pruneAllocations(draft.allocations, new Set(docs.map((d) => d.id)));
    if (Object.keys(pruned).length !== Object.keys(draft.allocations).length) {
      onChange({ ...draft, allocations: pruned });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, readOnly]);

  const totals = allocationTotals(
    draft.amount,
    Object.values(draft.allocations).map((v) => ({ allocatedAmount: v })),
  );
  const overOpen = useMemo(
    () => (readOnly ? new Set<string>() : new Set(allocationsOverOpen(draft.allocations, docs))),
    [draft.allocations, docs, readOnly],
  );
  const has = (code: PaymentDraftIssue) => showIssues && issues.includes(code);

  const set = (patch: Partial<PaymentDraft>) => onChange({ ...draft, ...patch });

  const methodLabels: Record<PaymentMethod, string> = {
    CASH: L.methodCash,
    BANK_TRANSFER: L.methodBankTransfer,
    CHEQUE: L.methodCheque,
    CARD: L.methodCard,
  };

  return (
    <div className="space-y-6">
      <div className="grid gap-4 rounded-xl border border-erp-border bg-erp-surface p-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={L.paymentType} htmlFor="pay-type" required>
          <select
            id="pay-type"
            className={inputClass}
            value={draft.paymentType}
            disabled={readOnly || lockType}
            onChange={(e) =>
              set({ paymentType: e.target.value as PaymentType, partnerId: '', allocations: {} })
            }
          >
            <option value="RECEIPT">{L.receipt}</option>
            <option value="PAYMENT">{L.payment}</option>
          </select>
        </Field>

        <Field
          label={isReceipt ? L.customer : L.supplier}
          htmlFor="pay-partner"
          required
          error={has('PARTNER_REQUIRED') ? L.requiredField : partners.error}
        >
          <select
            id="pay-partner"
            className={inputClass}
            value={draft.partnerId}
            disabled={readOnly}
            onChange={(e) => set({ partnerId: e.target.value, allocations: {} })}
          >
            <option value="">{partners.loading ? L.loading : L.select}</option>
            {partnerList.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} - {pickLocalized(locale, p.nameEn, p.nameAr)}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label={L.bankCashAccount}
          htmlFor="pay-account"
          required
          error={has('ACCOUNT_REQUIRED') ? L.requiredField : accounts.error}
        >
          <select
            id="pay-account"
            className={inputClass}
            value={draft.bankCashAccountId}
            disabled={readOnly}
            onChange={(e) => set({ bankCashAccountId: e.target.value })}
          >
            <option value="">{accounts.loading ? L.loading : L.select}</option>
            {accountList.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} - {pickLocalized(locale, a.nameEn, a.nameAr)} ({a.currencyCode})
              </option>
            ))}
          </select>
        </Field>

        <Field
          label={L.paymentDate}
          htmlFor="pay-date"
          required
          error={has('DATE_REQUIRED') ? L.requiredField : null}
        >
          <input
            id="pay-date"
            type="date"
            className={inputClass}
            value={draft.paymentDate}
            disabled={readOnly}
            onChange={(e) => set({ paymentDate: e.target.value })}
          />
        </Field>

        <Field label={L.paymentMethod} htmlFor="pay-method" required>
          <select
            id="pay-method"
            className={inputClass}
            value={draft.paymentMethod}
            disabled={readOnly}
            onChange={(e) => set({ paymentMethod: e.target.value as PaymentMethod })}
          >
            {(Object.keys(methodLabels) as PaymentMethod[]).map((m) => (
              <option key={m} value={m}>
                {methodLabels[m]}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label={L.amount}
          htmlFor="pay-amount"
          required
          error={has('AMOUNT_INVALID') ? L.invalidAmount : null}
        >
          <input
            id="pay-amount"
            dir="ltr"
            inputMode="decimal"
            className={`${inputClass} text-end`}
            value={draft.amount}
            disabled={readOnly}
            placeholder="0.0000"
            onChange={(e) => set({ amount: e.target.value })}
          />
        </Field>

        <Field label={L.referenceNo} htmlFor="pay-ref">
          <input
            id="pay-ref"
            className={inputClass}
            value={draft.referenceNo}
            maxLength={64}
            disabled={readOnly}
            onChange={(e) => set({ referenceNo: e.target.value })}
          />
        </Field>

        <Field
          label={`${L.currency} (${L.optional})`}
          htmlFor="pay-currency"
          error={has('CURRENCY_INVALID') ? L.requiredField : null}
        >
          <input
            id="pay-currency"
            dir="ltr"
            className={inputClass}
            value={draft.currencyCode}
            maxLength={3}
            disabled={readOnly}
            onChange={(e) => set({ currencyCode: e.target.value.toUpperCase() })}
          />
        </Field>

        <Field
          label={`${L.exchangeRate} (${L.optional})`}
          htmlFor="pay-rate"
          error={has('RATE_INVALID') ? L.invalidRate : null}
        >
          <input
            id="pay-rate"
            dir="ltr"
            inputMode="decimal"
            className={`${inputClass} text-end`}
            value={draft.exchangeRate}
            disabled={readOnly}
            onChange={(e) => set({ exchangeRate: e.target.value })}
          />
        </Field>

        <Field label={L.memo} htmlFor="pay-memo" className="sm:col-span-2 lg:col-span-3">
          <textarea
            id="pay-memo"
            rows={2}
            maxLength={1000}
            className={inputClass}
            value={draft.memo}
            disabled={readOnly}
            onChange={(e) => set({ memo: e.target.value })}
          />
        </Field>
      </div>

      <div className="rounded-xl border border-erp-border bg-erp-surface">
        <div className="flex flex-wrap items-center gap-3 border-b border-erp-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-bold text-erp-ink">{L.allocations}</h2>
            <p className="text-xs text-erp-muted">{L.allocationsHint}</p>
            {paymentCurrency !== '' ? (
              <p className="text-xs text-erp-muted">
                {L.currencyFilterNote} ({paymentCurrency})
              </p>
            ) : null}
          </div>
          {!readOnly ? (
            <button
              type="button"
              className={secondaryButtonClass}
              disabled={docs.length === 0}
              onClick={() => set({ allocations: autoAllocate(draft.amount, docs) })}
            >
              {L.allocateAuto}
            </button>
          ) : null}
        </div>

        <div className="space-y-3 p-4">
          {draft.partnerId === '' ? (
            <EmptyBlock label={L.selectPartnerFirst} />
          ) : openDocs.loading ? (
            <LoadingBlock label={L.loadingDocuments} />
          ) : openDocs.error ? (
            <ErrorAlert message={openDocs.error} onRetry={openDocs.reload} retryLabel={L.retry} />
          ) : docs.length === 0 ? (
            <EmptyBlock label={L.noOpenDocuments} />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-erp-border text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
                  <tr>
                    <th scope="col" className="px-3 py-2 text-start">
                      {isReceipt ? L.invoiceTarget : L.billTarget}
                    </th>
                    <th scope="col" className="px-3 py-2 text-end">
                      {L.total}
                    </th>
                    <th scope="col" className="px-3 py-2 text-end">
                      {L.outstanding}
                    </th>
                    <th scope="col" className="px-3 py-2 text-end">
                      {L.allocatedAmount}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-erp-border">
                  {docs.map((doc) => (
                    <tr key={doc.id}>
                      <td className="px-3 py-2 font-mono text-xs font-semibold">{doc.docNumber}</td>
                      <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                        {formatMoneyDisplay(doc.grandTotal, locale, doc.currencyCode)}
                      </td>
                      <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                        {formatMoneyDisplay(outstandingOf(doc), locale, doc.currencyCode)}
                      </td>
                      <td className="px-3 py-2 text-end">
                        <input
                          dir="ltr"
                          inputMode="decimal"
                          aria-label={`${L.allocatedAmount} ${doc.docNumber}`}
                          className={`${inputClass} w-36 text-end`}
                          aria-invalid={overOpen.has(doc.id) ? true : undefined}
                          value={draft.allocations[doc.id] ?? ''}
                          disabled={readOnly}
                          placeholder="0.0000"
                          onChange={(e) =>
                            set({ allocations: { ...draft.allocations, [doc.id]: e.target.value } })
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <dl className="flex flex-wrap gap-x-8 gap-y-1 text-sm">
            <div className="flex gap-2">
              <dt className="text-erp-muted">{L.allocated}</dt>
              <dd className="font-semibold tabular-nums" dir="ltr">
                {formatMoneyDisplay(totals.allocated, locale)}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-erp-muted">{L.unallocated}</dt>
              <dd className="font-semibold tabular-nums" dir="ltr">
                {formatMoneyDisplay(totals.unallocated, locale)}
              </dd>
            </div>
          </dl>
          {has('ALLOCATION_EXCEEDS') || totals.exceeds ? (
            <p role="alert" className="text-xs text-rose-700">
              {L.allocationExceeds}
            </p>
          ) : null}
          {overOpen.size > 0 ? (
            <p role="alert" className="text-xs text-rose-700">
              {L.allocationExceedsOpen}
            </p>
          ) : null}
          {has('ALLOCATION_INVALID') ? (
            <p role="alert" className="text-xs text-rose-700">
              {L.invalidAmount}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
