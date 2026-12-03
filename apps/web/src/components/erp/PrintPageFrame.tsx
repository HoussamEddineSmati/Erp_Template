'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import type { ErpDictionary } from '@/lib/i18n';
import { ErrorAlert, LoadingBlock } from './Feedback';

/** Screen chrome around a print template: back link, loading/error/not-posted states. */
export function PrintPageFrame({
  dict,
  backHref,
  loading,
  error,
  onRetry,
  notPosted,
  forbidden = false,
  children,
}: {
  dict: ErpDictionary;
  backHref: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  notPosted: boolean;
  /** True when the user lacks the print permission. */
  forbidden?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="space-y-4">
      <div className="no-print">
        <Link
          href={backHref}
          className="inline-flex items-center gap-2 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium text-erp-ink hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
        >
          <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          {dict.common.back}
        </Link>
      </div>
      {loading ? <LoadingBlock dict={dict} /> : null}
      {error ? <ErrorAlert message={error} dict={dict} onRetry={onRetry} /> : null}
      {forbidden ? (
        <div
          role="alert"
          className="no-print rounded-lg border border-rose-200 bg-rose-50 px-4 py-2 text-sm text-rose-800"
        >
          {dict.pages.noPermission}
        </div>
      ) : notPosted ? (
        <div
          role="status"
          className="no-print rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800"
        >
          {dict.pages.printNotAvailable}
        </div>
      ) : (
        // Never render the template (and its QR) for drafts / unposted documents.
        children
      )}
    </div>
  );
}
