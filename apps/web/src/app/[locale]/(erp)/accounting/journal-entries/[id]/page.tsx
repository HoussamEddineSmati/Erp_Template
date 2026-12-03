'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import type { DocumentAction } from '@erp/shared/document-lifecycle';
import { AuditTimelineDrawer, type AuditLogEntryItem } from '@/components/erp/AuditTimelineDrawer';
import { DocumentPageShell } from '@/components/erp/DocumentPageShell';
import { apiGet, apiPost } from '@/lib/api-client';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import { errorMessageOf, toArray, withQuery } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  Field,
  LoadingBlock,
  Modal,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { JournalEntry, LedgerAccount } from '@/features/finance-admin/types';

export default function JournalEntryDetailPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';
  const base = `/${locale}/accounting/journal-entries`;

  const query = useApiQuery<JournalEntry>(id ? `/accounting/journals/${id}` : null, L.loadFailed);
  const accountsQuery = useApiQuery<LedgerAccount[]>(
    withQuery('/accounting/accounts', { includeInactive: true }),
    L.loadFailed,
  );
  const entry = query.data;

  const accountNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of toArray<LedgerAccount>(accountsQuery.data)) {
      map.set(a.id, `${a.code} - ${pickLocalized(locale, a.nameEn, a.nameAr)}`);
    }
    return map;
  }, [accountsQuery.data, locale]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const [reason, setReason] = useState('');

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntryItem[]>([]);

  const canReverse = entry?.status === 'POSTED' && can('accounting:journal:reverse');

  const reverse = async () => {
    if (!entry) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = reason.trim() === '' ? {} : { reason: reason.trim() };
      const contra = await apiPost<{ id: string }>(`/accounting/journals/${entry.id}/reverse`, body);
      setReverseOpen(false);
      setReason('');
      setNotice(L.journalReversed);
      if (contra?.id) {
        setNotice(`${L.journalReversed} ${L.reversedBy}: ${contra.id.slice(0, 8)}`);
      }
      query.reload();
    } catch (err) {
      setError(errorMessageOf(err, L.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  const openAudit = async () => {
    if (!entry) {
      return;
    }
    setAuditOpen(true);
    setAuditLoading(true);
    setAuditError(null);
    try {
      const rows = await apiGet<AuditLogEntryItem[]>(`/audit/entity/JOURNAL_ENTRY/${entry.id}`);
      setAuditEntries(toArray<AuditLogEntryItem>(rows));
    } catch (err) {
      setAuditError(errorMessageOf(err, L.loadFailed));
    } finally {
      setAuditLoading(false);
    }
  };

  if (query.loading && !entry) {
    return (
      <div dir={dir}>
        <LoadingBlock label={L.loading} />
      </div>
    );
  }
  if (!entry) {
    return (
      <div dir={dir} className="space-y-4">
        <ErrorAlert message={query.error ?? L.loadFailed} onRetry={query.reload} retryLabel={L.retry} />
        <button type="button" onClick={() => router.push(base)} className={secondaryButtonClass}>
          {dict.common.back}
        </button>
      </div>
    );
  }

  const allowedActions: DocumentAction[] = canReverse ? ['REVERSE'] : [];
  const lines = entry.lines ?? [];

  return (
    <>
      <DocumentPageShell
        locale={locale}
        dict={dict}
        title={L.journalDetailTitle}
        docNumber={entry.entryNumber}
        status={entry.status}
        subtitle={entry.memo ?? undefined}
        backHref={base}
        isBusy={busy}
        allowedActions={allowedActions}
        onWorkflowAction={() => {
          setError(null);
          setReverseOpen(true);
        }}
        onOpenAudit={can('audit:log:read') ? openAudit : undefined}
        errorBanner={reverseOpen ? null : error}
      >
        <div dir={dir} className="space-y-4">
          <SuccessAlert message={notice} />
          <ErrorAlert message={accountsQuery.error} onRetry={accountsQuery.reload} retryLabel={L.retry} />

          <dl className="grid gap-3 rounded-xl border border-erp-border bg-erp-surface p-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs font-semibold text-erp-muted">{L.postingDate}</dt>
              <dd className="mt-0.5 font-medium">{entry.postingDate}</dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-erp-muted">{L.source}</dt>
              <dd className="mt-0.5 font-medium">
                {entry.sourceModule} / {entry.sourceDocType} {entry.sourceDocNumber}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold text-erp-muted">{L.memo}</dt>
              <dd className="mt-0.5 font-medium">{entry.memo ?? ''}</dd>
            </div>
            {entry.reversedByEntryId ? (
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.reversedBy}</dt>
                <dd className="mt-0.5">
                  <Link
                    href={`${base}/${entry.reversedByEntryId}`}
                    className="font-medium text-erp-primary hover:underline"
                  >
                    {entry.reversedByEntryId.slice(0, 8)}
                  </Link>
                </dd>
              </div>
            ) : null}
            {entry.reversalOfEntryId ? (
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.reversalOf}</dt>
                <dd className="mt-0.5">
                  <Link
                    href={`${base}/${entry.reversalOfEntryId}`}
                    className="font-medium text-erp-primary hover:underline"
                  >
                    {entry.reversalOfEntryId.slice(0, 8)}
                  </Link>
                </dd>
              </div>
            ) : null}
          </dl>

          <div className="overflow-x-auto rounded-xl border border-erp-border bg-erp-surface">
            <table className="min-w-full divide-y divide-erp-border text-sm">
              <caption className="sr-only">{L.lines}</caption>
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wider text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-2 text-start">#</th>
                  <th scope="col" className="px-3 py-2 text-start">{L.account}</th>
                  <th scope="col" className="px-3 py-2 text-start">{L.description}</th>
                  <th scope="col" className="px-3 py-2 text-end">{L.debit}</th>
                  <th scope="col" className="px-3 py-2 text-end">{L.credit}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-erp-border">
                {lines.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-8 text-center text-erp-muted">
                      {L.noResults}
                    </td>
                  </tr>
                ) : (
                  lines.map((line) => (
                    <tr key={line.id}>
                      <td className="px-3 py-2">{line.lineNo}</td>
                      <td className="px-3 py-2">{accountNames.get(line.accountId) ?? line.accountId.slice(0, 8)}</td>
                      <td className="px-3 py-2">{line.description ?? ''}</td>
                      <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                        {formatMoneyDisplay(line.debit, locale, line.currencyCode)}
                      </td>
                      <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                        {formatMoneyDisplay(line.credit, locale, line.currencyCode)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              <tfoot className="bg-slate-50 text-sm font-semibold">
                <tr>
                  <td className="px-3 py-2" colSpan={3}>
                    {L.total}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                    {formatMoneyDisplay(entry.totalDebit, locale)}
                  </td>
                  <td className="px-3 py-2 text-end tabular-nums" dir="ltr">
                    {formatMoneyDisplay(entry.totalCredit, locale)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </DocumentPageShell>

      <Modal
        open={reverseOpen}
        title={L.reverseJournal}
        onClose={() => setReverseOpen(false)}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={() => setReverseOpen(false)} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="button" onClick={reverse} disabled={busy} className={primaryButtonClass}>
              {busy ? L.saving : L.confirm}
            </button>
          </>
        }
      >
        <p className="text-sm text-erp-muted">{L.reverseJournalHint}</p>
        <ErrorAlert message={error} />
        <Field label={L.reason} htmlFor="je-reason">
          <textarea
            id="je-reason"
            rows={3}
            maxLength={500}
            className={inputClass}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Field>
      </Modal>

      <AuditTimelineDrawer
        locale={locale}
        dict={dict}
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        entries={auditEntries}
        loading={auditLoading}
        error={auditError}
        entityLabel={entry.entryNumber}
      />
    </>
  );
}
