'use client';

import { useEffect, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';

export function Modal({
  locale,
  dict,
  title,
  onClose,
  children,
  wide = false,
}: {
  locale: Locale;
  dict: ErpDictionary;
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div
      dir={getDirection(locale)}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 no-print"
    >
      <div className="fixed inset-0 bg-slate-900/40" onClick={onClose} aria-hidden="true" />
      <div
        className={`relative z-10 my-8 w-full ${
          wide ? 'max-w-3xl' : 'max-w-xl'
        } rounded-xl border border-erp-border bg-erp-surface shadow-xl`}
      >
        <div className="flex items-center justify-between border-b border-erp-border px-5 py-3">
          <h2 className="text-base font-semibold text-erp-ink">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.pages.close}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}
