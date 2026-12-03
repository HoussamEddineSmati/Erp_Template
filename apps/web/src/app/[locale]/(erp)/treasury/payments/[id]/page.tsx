'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import type { DocumentAction } from '@erp/shared/document-lifecycle';
import { AuditTimelineDrawer, type AuditLogEntryItem } from '@/components/erp/AuditTimelineDrawer';
import { DocumentPageShell } from '@/components/erp/DocumentPageShell';
import { apiGet, apiPatch, apiPost } from '@/lib/api-client';
import {
  PAYMENT_ACTION_PERMISSION,
  buildPaymentPayload,
  draftFromPayment,
  emptyPaymentDraft,
  errorMessageOf,
  paymentActionBody,
  paymentActionPath,
  paymentActionsFor,
  toArray,
  validatePaymentDraft,
  type PaymentDraft,
} from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import { PaymentForm } from '@/features/finance-admin/PaymentForm';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  LoadingBlock,
  Modal,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { PaymentEntry } from '@/features/finance-admin/types';

export default function PaymentDetailPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const params = useParams<{ id: string }>();
  const id = typeof params?.id === 'string' ? params.id : '';

  const query = useApiQuery<PaymentEntry>(id ? `/treasury/payments/${id}` : null, L.loadFailed);
  const payment = query.data;

  const [draft, setDraft] = useState<PaymentDraft>(() => emptyPaymentDraft(''));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showIssues, setShowIssues] = useState(false);

  const [pendingAction, setPendingAction] = useState<DocumentAction | null>(null);
  const [note, setNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);

  const [auditOpen, setAuditOpen] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntryItem[]>([]);

  useEffect(() => {
    if (payment) {
      setDraft(draftFromPayment(payment));
      setDirty(false);
    }
  }, [payment]);

  const editable = payment?.status === 'DRAFT' && can('treasury:payment:create');
  const issues = validatePaymentDraft(draft);
  const base = `/${locale}/treasury/payments`;

  const allowedActions = paymentActionsFor(payment?.status).filter((a) =>
    can(PAYMENT_ACTION_PERMISSION[a]),
  );

  const save = async () => {
    if (!payment) {
      return;
    }
    setShowIssues(true);
    setError(null);
    setNotice(null);
    if (issues.length > 0) {
      return;
    }
    setBusy(true);
    try {
      await apiPatch<PaymentEntry>(`/treasury/payments/${payment.id}`, buildPaymentPayload(draft, 'update'));
      setNotice(L.saved);
      query.reload();
    } catch (err) {
      setError(errorMessageOf(err, L.saveFailed));
    } finally {
      setBusy(false);
    }
  };

  const runAction = useCallback(
    async (action: DocumentAction, text: string) => {
      if (!payment) {
        return false;
      }
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        await apiPost(paymentActionPath(payment.id, action), paymentActionBody(action, text));
        setNotice(L.statusChanged);
        query.reload();
        return true;
      } catch (err) {
        setError(errorMessageOf(err, L.actionFailed));
        return false;
      } finally {
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [payment, L, query.reload],
  );

  const onWorkflowAction = (action: DocumentAction) => {
    if (action === 'APPROVE' || action === 'REJECT' || action === 'REVERSE') {
      setNote('');
      setNoteError(null);
      setPendingAction(action);
      return;
    }
    void runAction(action, '');
  };

  const confirmPending = async () => {
    if (!pendingAction || !payment) {
      return;
    }
    const ok = await runAction(pendingAction, note);
    if (ok) {
      setPendingAction(null);
    } else {
      setNoteError(null);
    }
  };

  const openAudit = async () => {
    if (!payment) {
      return;
    }
    setAuditOpen(true);
    setAuditLoading(true);
    setAuditError(null);
    try {
      const rows = await apiGet<AuditLogEntryItem[]>(`/audit/entity/payment_entry/${payment.id}`);
      setAuditEntries(toArray<AuditLogEntryItem>(rows));
    } catch (err) {
      setAuditError(errorMessageOf(err, L.loadFailed));
    } finally {
      setAuditLoading(false);
    }
  };

  if (query.loading && !payment) {
    return (
      <div dir={dir}>
        <LoadingBlock label={L.loading} />
      </div>
    );
  }
  if (!payment) {
    return (
      <div dir={dir} className="space-y-4">
        <ErrorAlert message={query.error ?? L.loadFailed} onRetry={query.reload} retryLabel={L.retry} />
        <Link href={base} className="text-sm font-medium text-erp-primary hover:underline">
          {dict.common.back}
        </Link>
      </div>
    );
  }

  const needsComment = pendingAction === 'APPROVE' || pendingAction === 'REJECT';

  return (
    <>
      <DocumentPageShell
        locale={locale}
        dict={dict}
        title={L.paymentDetailTitle}
        docNumber={payment.docNumber}
        status={payment.status}
        backHref={base}
        isDirty={dirty}
        isBusy={busy}
        canSave={Boolean(editable)}
        onSave={save}
        allowedActions={allowedActions}
        onWorkflowAction={onWorkflowAction}
        onOpenAudit={can('audit:log:read') ? openAudit : undefined}
        errorBanner={error}
      >
        <div dir={dir} className="space-y-4">
          <SuccessAlert message={notice} />
          {!editable && (payment.status === 'POSTED' || payment.status === 'REVERSED') ? (
            <p className="text-sm text-erp-muted">{L.paymentLocked}</p>
          ) : null}
          {payment.journalEntryId ? (
            <p className="text-sm">
              <span className="text-erp-muted">{L.journalEntry}: </span>
              <Link
                href={`/${locale}/accounting/journal-entries/${payment.journalEntryId}`}
                className="font-medium text-erp-primary hover:underline"
              >
                {payment.journalEntryId.slice(0, 8)}
              </Link>
            </p>
          ) : null}
          {query.error ? <ErrorAlert message={query.error} onRetry={query.reload} retryLabel={L.retry} /> : null}
          <PaymentForm
            draft={draft}
            onChange={(next) => {
              setDraft(next);
              setDirty(true);
            }}
            readOnly={!editable || busy}
            lockType
            issues={issues}
            showIssues={showIssues}
          />
          {!can('treasury:payment:read') ? <EmptyBlock label={L.noPermission} /> : null}
        </div>
      </DocumentPageShell>

      <Modal
        open={pendingAction !== null}
        title={L.confirmAction}
        onClose={() => setPendingAction(null)}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={() => setPendingAction(null)} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="button" disabled={busy} onClick={confirmPending} className={primaryButtonClass}>
              {busy ? L.saving : L.confirm}
            </button>
          </>
        }
      >
        {pendingAction ? (
          <p className="text-sm font-semibold text-erp-ink">
            {pendingAction === 'APPROVE'
              ? dict.actions.approve
              : pendingAction === 'REJECT'
                ? dict.actions.reject
                : dict.actions.reverse}{' '}
            - {payment.docNumber}
          </p>
        ) : null}
        <ErrorAlert message={error} />
        <Field
          label={pendingAction === 'REVERSE' ? L.reverseReasonHint : L.actionNote}
          htmlFor="pay-note"
          hint={needsComment ? L.approvalCommentHint : undefined}
          error={noteError}
        >
          <textarea
            id="pay-note"
            rows={3}
            maxLength={500}
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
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
        entityLabel={payment.docNumber}
      />
    </>
  );
}
