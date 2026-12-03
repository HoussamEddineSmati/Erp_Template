'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export const inputClass =
  'w-full rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm text-erp-ink placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary disabled:bg-slate-100 disabled:text-slate-500';

export const primaryButtonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-lg bg-erp-primary px-4 py-2 text-sm font-semibold text-white hover:bg-erp-primary-hover disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary';

export const secondaryButtonClass =
  'inline-flex items-center justify-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-2 text-sm font-medium text-erp-ink hover:bg-slate-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary';

export const linkButtonClass =
  'text-sm font-medium text-erp-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary rounded';

export interface PageFrameProps {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  dir: 'ltr' | 'rtl';
}

export function PageFrame({ title, subtitle, actions, children, dir }: PageFrameProps) {
  return (
    <section dir={dir} className="space-y-5">
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold tracking-tight text-erp-ink">{title}</h1>
          {subtitle ? <p className="mt-1 text-sm text-erp-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className="ms-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}

export function ErrorAlert({
  message,
  onRetry,
  retryLabel,
}: {
  message: string | null | undefined;
  onRetry?: () => void;
  retryLabel?: string;
}) {
  if (!message) {
    return null;
  }
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
    >
      <span className="min-w-0 flex-1 break-words">{message}</span>
      {onRetry ? (
        <button type="button" onClick={onRetry} className={secondaryButtonClass}>
          {retryLabel ?? 'Retry'}
        </button>
      ) : null}
    </div>
  );
}

export function SuccessAlert({ message }: { message: string | null | undefined }) {
  if (!message) {
    return null;
  }
  return (
    <div
      role="status"
      className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
    >
      {message}
    </div>
  );
}

export function LoadingBlock({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      className="rounded-xl border border-erp-border bg-erp-surface px-4 py-10 text-center text-sm text-erp-muted"
    >
      {label}
    </div>
  );
}

export function EmptyBlock({ label }: { label: string }) {
  return (
    <div className="rounded-xl border border-dashed border-erp-border bg-erp-surface px-4 py-10 text-center text-sm text-erp-muted">
      {label}
    </div>
  );
}

export interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string | null;
  required?: boolean;
  children: ReactNode;
  className?: string;
}

export function Field({ label, htmlFor, hint, error, required, children, className }: FieldProps) {
  return (
    <div className={className}>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-semibold text-slate-700">
        {label}
        {required ? <span className="ms-0.5 text-rose-600">*</span> : null}
      </label>
      {children}
      {hint && !error ? <p className="mt-1 text-xs text-erp-muted">{hint}</p> : null}
      {error ? (
        <p role="alert" className="mt-1 text-xs text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface ModalProps {
  open: boolean;
  title: string;
  onClose: () => void;
  closeLabel: string;
  dir: 'ltr' | 'rtl';
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}

/** Accessible modal dialog: Escape closes, focus moves into the dialog on open. */
export function Modal({ open, title, onClose, closeLabel, dir, children, footer, wide }: ModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) {
      return;
    }
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus?.();
    };
  }, [open]);

  if (!open) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 sm:p-8">
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        dir={dir}
        className={`w-full ${wide ? 'max-w-3xl' : 'max-w-xl'} rounded-xl border border-erp-border bg-erp-surface shadow-xl focus:outline-none`}
      >
        <div className="flex items-center gap-3 border-b border-erp-border px-5 py-3">
          <h2 id={titleId} className="min-w-0 flex-1 text-base font-bold text-erp-ink">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="space-y-4 px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-erp-border px-5 py-3">
            {footer}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function Pill({ tone, children }: { tone: 'green' | 'slate' | 'amber' | 'rose' | 'blue'; children: ReactNode }) {
  const tones: Record<typeof tone, string> = {
    green: 'border-emerald-300 bg-emerald-50 text-emerald-800',
    slate: 'border-slate-300 bg-slate-100 text-slate-700',
    amber: 'border-amber-300 bg-amber-50 text-amber-800',
    rose: 'border-rose-300 bg-rose-50 text-rose-800',
    blue: 'border-blue-300 bg-blue-50 text-blue-800',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${tones[tone]}`}
    >
      {children}
    </span>
  );
}
