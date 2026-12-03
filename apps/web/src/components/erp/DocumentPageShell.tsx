'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  History,
  Printer,
  RotateCcw,
  Save,
  Send,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  canTransition,
  type DocumentAction,
  type DocumentStatus,
} from '@erp/shared/document-lifecycle';
import { getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';

export interface DocumentPageShellProps {
  locale: Locale;
  dict: ErpDictionary;
  title: string;
  subtitle?: string;
  docNumber?: string;
  status?: DocumentStatus;
  backHref?: string;
  onBack?: () => void;
  isDirty?: boolean;
  isBusy?: boolean;
  canSave?: boolean;
  onSave?: () => void;
  allowedActions?: ReadonlyArray<DocumentAction>;
  onWorkflowAction?: (action: DocumentAction) => void;
  onPrint?: () => void;
  onOpenAudit?: () => void;
  extraHeaderActions?: ReactNode;
  errorBanner?: string | null;
  children: ReactNode;
}

const STATUS_BADGE_CLASSES: Record<DocumentStatus, string> = {
  DRAFT: 'border-slate-300 bg-slate-100 text-slate-700',
  PENDING_APPROVAL: 'border-amber-300 bg-amber-50 text-amber-800',
  APPROVED: 'border-blue-300 bg-blue-50 text-blue-800',
  POSTED: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  REVERSED: 'border-rose-300 bg-rose-50 text-rose-800',
};

export function getAvailableDocumentActions(status?: DocumentStatus): DocumentAction[] {
  if (!status) {
    return [];
  }
  const candidates: DocumentAction[] = [];
  if (canTransition(status, 'PENDING_APPROVAL')) {
    candidates.push('SUBMIT');
  }
  if (status === 'PENDING_APPROVAL' && canTransition(status, 'APPROVED')) {
    candidates.push('APPROVE');
  }
  if (status === 'PENDING_APPROVAL' && canTransition(status, 'DRAFT')) {
    candidates.push('REJECT');
  }
  if (canTransition(status, 'POSTED')) {
    candidates.push('POST');
  }
  if (canTransition(status, 'REVERSED')) {
    candidates.push('REVERSE');
  }
  return candidates;
}

function getActionMeta(
  action: DocumentAction,
  dict: ErpDictionary,
): { label: string; className: string; icon: ReactNode } {
  switch (action) {
    case 'SUBMIT':
      return {
        label: dict.actions.submit,
        className: 'bg-indigo-600 text-white hover:bg-indigo-700',
        icon: <Send className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />,
      };
    case 'APPROVE':
      return {
        label: dict.actions.approve,
        className: 'bg-blue-700 text-white hover:bg-blue-800',
        icon: <CheckCircle2 className="h-4 w-4" aria-hidden="true" />,
      };
    case 'REJECT':
      return {
        label: dict.actions.reject,
        className: 'border border-rose-300 bg-white text-rose-700 hover:bg-rose-50',
        icon: <XCircle className="h-4 w-4" aria-hidden="true" />,
      };
    case 'POST':
      return {
        label: dict.actions.post,
        className: 'bg-emerald-700 text-white hover:bg-emerald-800',
        icon: <ShieldCheck className="h-4 w-4" aria-hidden="true" />,
      };
    case 'REVERSE':
      return {
        label: dict.actions.reverse,
        className: 'border border-rose-300 bg-rose-50 text-rose-800 hover:bg-rose-100',
        icon: <RotateCcw className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />,
      };
  }
}

export function DocumentPageShell({
  locale,
  dict,
  title,
  subtitle,
  docNumber,
  status,
  backHref,
  onBack,
  isDirty = false,
  isBusy = false,
  canSave = true,
  onSave,
  allowedActions,
  onWorkflowAction,
  onPrint,
  onOpenAudit,
  extraHeaderActions,
  errorBanner,
  children,
}: DocumentPageShellProps) {
  const dir = getDirection(locale);
  const computedActions = allowedActions ?? getAvailableDocumentActions(status);
  const isImmutableStatus = status === 'POSTED' || status === 'REVERSED';
  const showSaveButton = Boolean(onSave) && canSave && !isImmutableStatus;

  return (
    <div dir={dir} className="space-y-6">
      <div className="rounded-xl border border-erp-border bg-erp-surface p-4 sm:p-5 shadow-sm no-print">
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            {backHref ? (
              <Link
                href={backHref}
                aria-label={dict.common.back}
                className="mt-0.5 rounded-lg border border-erp-border p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </Link>
            ) : onBack ? (
              <button
                type="button"
                onClick={onBack}
                aria-label={dict.common.back}
                className="mt-0.5 rounded-lg border border-erp-border p-2 text-slate-600 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </button>
            ) : null}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-erp-ink">
                  {title}
                </h1>
                {docNumber ? (
                  <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                    {docNumber}
                  </span>
                ) : null}
                {status ? (
                  <span
                    className={`ms-1 inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE_CLASSES[status]}`}
                  >
                    {dict.statuses[status]}
                  </span>
                ) : null}
                {isDirty ? (
                  <span className="text-xs font-medium text-amber-700">
                    • {locale === 'ar' ? 'تعديلات غير محفوظة' : 'Unsaved changes'}
                  </span>
                ) : null}
              </div>
              {subtitle ? (
                <p className="mt-1 text-sm text-erp-muted">{subtitle}</p>
              ) : null}
            </div>
          </div>

          <div className="ms-auto flex flex-wrap items-center gap-2">
            {extraHeaderActions}

            {onOpenAudit ? (
              <button
                type="button"
                onClick={onOpenAudit}
                className="inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm font-medium text-erp-ink hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <History className="h-4 w-4 text-erp-muted" aria-hidden="true" />
                <span>{dict.common.auditTrail}</span>
              </button>
            ) : null}

            {onPrint ? (
              <button
                type="button"
                onClick={onPrint}
                className="inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm font-medium text-erp-ink hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <Printer className="h-4 w-4 text-erp-muted" aria-hidden="true" />
                <span>{dict.actions.print}</span>
              </button>
            ) : null}

            {showSaveButton ? (
              <button
                type="button"
                disabled={isBusy}
                onClick={onSave}
                className="inline-flex items-center gap-1.5 rounded-lg bg-erp-primary px-4 py-2 text-sm font-semibold text-white hover:bg-erp-primary-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>{dict.actions.save}</span>
              </button>
            ) : null}

            {onWorkflowAction
              ? computedActions.map((action) => {
                  const meta = getActionMeta(action, dict);
                  return (
                    <button
                      key={action}
                      type="button"
                      disabled={isBusy}
                      onClick={() => onWorkflowAction(action)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary ${meta.className}`}
                    >
                      {meta.icon}
                      <span>{meta.label}</span>
                    </button>
                  );
                })
              : null}
          </div>
        </div>

        {errorBanner ? (
          <div
            role="alert"
            aria-live="polite"
            className="mt-4 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
          >
            {errorBanner}
          </div>
        ) : null}
      </div>

      <div>{children}</div>
    </div>
  );
}
