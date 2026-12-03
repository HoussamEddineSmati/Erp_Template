'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import type { ErpDictionary } from '@/lib/i18n';

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-erp-ink">{title}</h1>
        {subtitle ? <p className="mt-1 text-sm text-erp-muted">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function ErrorAlert({
  message,
  dict,
  onRetry,
}: {
  message: string;
  dict: ErpDictionary;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 break-words text-start">{message}</p>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-800 hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          {dict.pages.retry}
        </button>
      ) : null}
    </div>
  );
}

export function SuccessNote({ message }: { message: string }) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800"
    >
      <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="text-start">{message}</span>
    </div>
  );
}

export function LoadingBlock({ dict }: { dict: ErpDictionary }) {
  return (
    <div
      role="status"
      aria-busy="true"
      className="flex items-center justify-center gap-3 rounded-xl border border-erp-border bg-erp-surface px-4 py-12 text-sm text-erp-muted"
    >
      <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-erp-primary border-t-transparent" />
      <span>{dict.common.loading}</span>
    </div>
  );
}

export function StatusBadge({ status, dict }: { status: string; dict: ErpDictionary }) {
  const classes: Record<string, string> = {
    DRAFT: 'border-slate-300 bg-slate-100 text-slate-700',
    PENDING_APPROVAL: 'border-amber-300 bg-amber-50 text-amber-800',
    APPROVED: 'border-blue-300 bg-blue-50 text-blue-800',
    POSTED: 'border-emerald-300 bg-emerald-50 text-emerald-800',
    REVERSED: 'border-rose-300 bg-rose-50 text-rose-800',
    OPEN: 'border-emerald-300 bg-emerald-50 text-emerald-800',
    CLOSED: 'border-amber-300 bg-amber-50 text-amber-800',
    LOCKED: 'border-rose-300 bg-rose-50 text-rose-800',
  };
  const labels = dict.statuses as Record<string, string>;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${
        classes[status] ?? 'border-slate-300 bg-slate-100 text-slate-700'
      }`}
    >
      {labels[status] ?? status}
    </span>
  );
}

export function ActiveBadge({ active, dict }: { active: boolean; dict: ErpDictionary }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${
        active
          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
          : 'border-slate-300 bg-slate-100 text-slate-600'
      }`}
    >
      {active ? dict.common.active : dict.common.inactive}
    </span>
  );
}

export const primaryButtonClass =
  'inline-flex items-center gap-2 rounded-lg bg-erp-primary px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-erp-primary-hover disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary focus-visible:ring-offset-2';

export const secondaryButtonClass =
  'inline-flex items-center gap-2 rounded-lg border border-erp-border bg-erp-surface px-3.5 py-2 text-sm font-medium text-erp-ink transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary';

export const inputClass =
  'w-full rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm text-erp-ink placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary disabled:bg-slate-50 disabled:text-slate-500';
