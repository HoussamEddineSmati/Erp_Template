'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Trash2 } from 'lucide-react';
import { DocumentPageShell } from '@/components/erp/DocumentPageShell';
import { apiPost } from '@/lib/api-client';
import { todayIso } from '@/lib/format';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import {
  accountNeedsPartner,
  buildJournalPayload,
  checkJournalBalance,
  emptyJournalLine,
  errorMessageOf,
  flattenAccountTree,
  postableAccounts,
  toArray,
  toPagedResult,
  validateJournalDraft,
  withQuery,
  type JournalDraftIssue,
} from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  Pill,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type {
  JournalEntry,
  JournalLineDraft,
  LedgerAccountNode,
  PagedResult,
  PartnerOption,
} from '@/features/finance-admin/types';

export default function NewJournalEntryPage() {
  const { locale, dir, dict, L, can, ready, companyId } = useFinance();
  const router = useRouter();
  const counter = useRef(2);
  const [postingDate, setPostingDate] = useState('');
  const [memo, setMemo] = useState('');
  const [lines, setLines] = useState<JournalLineDraft[]>([emptyJournalLine('line-0'), emptyJournalLine('line-1')]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showIssues, setShowIssues] = useState(false);

  useEffect(() => {
    setPostingDate((d) => (d === '' ? todayIso() : d));
  }, []);

  const accountsQuery = useApiQuery<LedgerAccountNode[]>(
    withQuery('/accounting/accounts/tree', { includeInactive: false }),
    L.loadFailed,
  );
  const accountOptions = useMemo(
    () => postableAccounts(flattenAccountTree(toArray<LedgerAccountNode>(accountsQuery.data))),
    [accountsQuery.data],
  );
  const accountRules = useMemo(() => accountOptions.map((r) => r.account), [accountOptions]);
  const needsPartnerFor = (accountId: string) =>
    accountNeedsPartner(accountRules.find((a) => a.id === accountId));
  const anyPartnerLine = lines.some((l) => l.accountId !== '' && needsPartnerFor(l.accountId));
  const partnersQuery = useApiQuery<PagedResult<PartnerOption>>(
    anyPartnerLine ? withQuery('/master-data/partners', { pageSize: 200, isActive: true }) : null,
    L.loadFailed,
  );
  const partnerList = toPagedResult<PartnerOption>(partnersQuery.data).items;
  const companiesQuery = useApiQuery<Array<{ id: string; baseCurrencyCode?: string }>>(
    '/org/companies',
    L.loadFailed,
  );
  const companies = toArray<{ id: string; baseCurrencyCode?: string }>(companiesQuery.data);
  const baseCurrency = (
    companies.find((c) => c.id === companyId) ?? (companies.length === 1 ? companies[0] : undefined)
  )?.baseCurrencyCode ?? '';
  const balance = checkJournalBalance(lines);
  const issues = validateJournalDraft(postingDate, lines, accountRules);
  const base = `/${locale}/accounting/journal-entries`;
  const allowed = can('accounting:journal:create') && can('accounting:journal:post');

  const issueLabels: Record<JournalDraftIssue, string> = {
    DATE_REQUIRED: L.issueDate,
    MIN_TWO_LINES: L.issueMinLines,
    ACCOUNT_REQUIRED: L.issueAccount,
    LINE_AMOUNT_INVALID: L.issueAmount,
    LINE_BOTH_SIDES: L.issueBothSides,
    LINE_NO_AMOUNT: L.issueNoAmount,
    PARTNER_REQUIRED: L.issuePartner,
    UNBALANCED: L.issueUnbalanced,
  };

  const updateLine = (key: string, patch: Partial<JournalLineDraft>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const addLine = () => {
    const key = `line-${counter.current}`;
    counter.current += 1;
    setLines((prev) => [...prev, emptyJournalLine(key)]);
  };

  const removeLine = (key: string) => setLines((prev) => (prev.length > 2 ? prev.filter((l) => l.key !== key) : prev));

  const post = async () => {
    setShowIssues(true);
    setError(null);
    if (issues.length > 0) {
      return;
    }
    if (baseCurrency === '') {
      setError(companiesQuery.error ?? L.baseCurrencyUnavailable);
      return;
    }
    setBusy(true);
    try {
      const created = await apiPost<JournalEntry>(
        '/accounting/journals',
        buildJournalPayload(postingDate, memo, lines, baseCurrency),
      );
      router.replace(`${base}/${created.id}`);
    } catch (err) {
      setError(errorMessageOf(err, L.saveFailed));
      setBusy(false);
    }
  };

  return (
    <DocumentPageShell
      locale={locale}
      dict={dict}
      title={L.journalNewTitle}
      backHref={base}
      isBusy={busy}
      extraHeaderActions={
        allowed ? (
          <button type="button" onClick={post} disabled={busy} className={primaryButtonClass}>
            {busy ? L.saving : L.postJournal}
          </button>
        ) : null
      }
      errorBanner={error}
    >
      <div dir={dir} className="space-y-6">
        {ready && !allowed ? <EmptyBlock label={L.noPermission} /> : null}
        <ErrorAlert message={accountsQuery.error} onRetry={accountsQuery.reload} retryLabel={L.retry} />
        {!companiesQuery.loading && baseCurrency === '' ? (
          <ErrorAlert message={companiesQuery.error ?? L.baseCurrencyUnavailable} onRetry={companiesQuery.reload} retryLabel={L.retry} />
        ) : null}
        <ErrorAlert message={partnersQuery.error} onRetry={partnersQuery.reload} retryLabel={L.retry} />

        <div className="grid gap-4 rounded-xl border border-erp-border bg-erp-surface p-4 sm:grid-cols-3">
          <Field label={L.postingDate} htmlFor="je-date" required error={showIssues && issues.includes('DATE_REQUIRED') ? L.issueDate : null}>
            <input
              id="je-date"
              type="date"
              className={inputClass}
              value={postingDate}
              disabled={busy}
              onChange={(e) => setPostingDate(e.target.value)}
            />
          </Field>
          <Field label={L.memo} htmlFor="je-memo" className="sm:col-span-2">
            <input
              id="je-memo"
              className={inputClass}
              value={memo}
              maxLength={1000}
              disabled={busy}
              onChange={(e) => setMemo(e.target.value)}
            />
          </Field>
        </div>

        <div className="rounded-xl border border-erp-border bg-erp-surface">
          <div className="flex flex-wrap items-center gap-3 border-b border-erp-border px-4 py-3">
            <h2 className="min-w-0 flex-1 text-sm font-bold text-erp-ink">{L.lines}</h2>
            <button type="button" onClick={addLine} disabled={busy} className={secondaryButtonClass}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {L.addLine}
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-erp-border text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start">{L.account}</th>
                  <th scope="col" className="px-3 py-2 text-start">{L.description}</th>
                  <th scope="col" className="px-3 py-2 text-end">{L.debit}</th>
                  <th scope="col" className="px-3 py-2 text-end">{L.credit}</th>
                  <th scope="col" className="px-3 py-2 text-end">
                    <span className="sr-only">{L.actions}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-erp-border">
                {lines.map((line, idx) => (
                  <tr key={line.key}>
                    <td className="px-3 py-2">
                      <select
                        aria-label={`${L.account} ${idx + 1}`}
                        className={`${inputClass} min-w-56`}
                        value={line.accountId}
                        disabled={busy}
                        onChange={(e) =>
                          updateLine(line.key, {
                            accountId: e.target.value,
                            partnerId: needsPartnerFor(e.target.value) ? line.partnerId : '',
                          })
                        }
                      >
                        <option value="">{accountsQuery.loading ? L.loading : L.select}</option>
                        {accountOptions.map((r) => (
                          <option key={r.account.id} value={r.account.id}>
                            {r.account.code} - {pickLocalized(locale, r.account.nameEn, r.account.nameAr)}
                          </option>
                        ))}
                      </select>
                      {needsPartnerFor(line.accountId) ? (
                        <select
                          aria-label={`${L.partner} ${idx + 1}`}
                          aria-invalid={showIssues && line.partnerId === ''}
                          className={`${inputClass} mt-1 min-w-56`}
                          value={line.partnerId}
                          disabled={busy}
                          onChange={(e) => updateLine(line.key, { partnerId: e.target.value })}
                        >
                          <option value="">{partnersQuery.loading ? L.loading : `${L.partner}...`}</option>
                          {partnerList.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.code} - {pickLocalized(locale, p.nameEn, p.nameAr)}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </td>
                    <td className="px-3 py-2">
                      <input
                        aria-label={`${L.description} ${idx + 1}`}
                        className={inputClass}
                        value={line.description}
                        maxLength={500}
                        disabled={busy}
                        onChange={(e) => updateLine(line.key, { description: e.target.value })}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        dir="ltr"
                        inputMode="decimal"
                        aria-label={`${L.debit} ${idx + 1}`}
                        className={`${inputClass} w-36 text-end`}
                        value={line.debit}
                        placeholder="0.0000"
                        disabled={busy}
                        onChange={(e) => updateLine(line.key, { debit: e.target.value })}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        dir="ltr"
                        inputMode="decimal"
                        aria-label={`${L.credit} ${idx + 1}`}
                        className={`${inputClass} w-36 text-end`}
                        value={line.credit}
                        placeholder="0.0000"
                        disabled={busy}
                        onChange={(e) => updateLine(line.key, { credit: e.target.value })}
                      />
                    </td>
                    <td className="px-3 py-2 text-end">
                      <button
                        type="button"
                        onClick={() => removeLine(line.key)}
                        disabled={busy || lines.length <= 2}
                        aria-label={`${L.removeLine} ${idx + 1}`}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-50 text-sm font-semibold">
                <tr>
                  <td className="px-3 py-2" colSpan={2}>
                    {L.total}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                    {formatMoneyDisplay(balance.totalDebit, locale)}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                    {formatMoneyDisplay(balance.totalCredit, locale)}
                  </td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-erp-border px-4 py-3 text-sm">
            <Pill tone={balance.isBalanced ? 'green' : 'amber'}>
              {balance.isBalanced ? L.balanced : L.unbalanced}
            </Pill>
            <span className="text-erp-muted">{L.difference}:</span>
            <span className="font-semibold tabular-nums" dir="ltr" data-testid="journal-difference">
              {formatMoneyDisplay(balance.difference, locale)}
            </span>
          </div>
        </div>

        {showIssues && issues.length > 0 ? (
          <ul role="alert" className="list-disc space-y-1 rounded-lg border border-rose-300 bg-rose-50 px-8 py-3 text-sm text-rose-800">
            {issues.map((i) => (
              <li key={i}>{issueLabels[i]}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </DocumentPageShell>
  );
}
