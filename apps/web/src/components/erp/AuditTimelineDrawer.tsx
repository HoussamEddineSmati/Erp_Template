'use client';

import { useEffect } from 'react';
import { History, X } from 'lucide-react';
import { getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';

export interface AuditLogEntryItem {
  id: string;
  action: string;
  entityType: string;
  entityId: string;
  actorUserId?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  beforeData?: Record<string, unknown> | null;
  afterData?: Record<string, unknown> | null;
  correlationId?: string | null;
  ipAddress?: string | null;
  createdAt: string;
}

export interface AuditFieldDiff {
  key: string;
  before: unknown;
  after: unknown;
}

export interface AuditTimelineDrawerProps {
  locale: Locale;
  dict: ErpDictionary;
  open: boolean;
  onClose: () => void;
  entries: ReadonlyArray<AuditLogEntryItem>;
  loading?: boolean;
  error?: string | null;
  entityLabel?: string;
}

function stringifyAuditValue(val: unknown): string {
  if (val === undefined) {
    return '—';
  }
  if (val === null) {
    return 'null';
  }
  if (typeof val === 'string') {
    return val;
  }
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function canonicalizeValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item, seen));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalizeValue(record[key], seen);
  }
  return sorted;
}

function canonicalStringify(value: unknown): string {
  if (value === undefined) {
    return '__undefined__';
  }
  try {
    return JSON.stringify(canonicalizeValue(value));
  } catch {
    return String(value);
  }
}

export function computeAuditFieldDiffs(
  beforeData: Record<string, unknown> | null | undefined,
  afterData: Record<string, unknown> | null | undefined,
): AuditFieldDiff[] {
  const before = beforeData ?? {};
  const after = afterData ?? {};
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();

  const diffs: AuditFieldDiff[] = [];
  for (const key of keys) {
    const bVal = before[key];
    const aVal = after[key];
    if (canonicalStringify(bVal) !== canonicalStringify(aVal)) {
      diffs.push({
        key,
        before: bVal,
        after: aVal,
      });
    }
  }
  return diffs;
}

export function AuditTimelineDrawer({
  locale,
  dict,
  open,
  onClose,
  entries,
  loading = false,
  error,
  entityLabel,
}: AuditTimelineDrawerProps) {
  useEffect(() => {
    if (!open) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  const dir = getDirection(locale);

  return (
    <div
      dir={dir}
      role="dialog"
      aria-modal="true"
      aria-label={dict.common.auditTrail}
      className="fixed inset-0 z-50 no-print"
    >
      <div
        className="fixed inset-0 bg-slate-900/40"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="fixed inset-y-0 end-0 flex w-full max-w-lg flex-col border-s border-erp-border bg-erp-surface shadow-xl">
        <div className="flex items-center gap-3 border-b border-erp-border px-5 py-4">
          <History className="h-5 w-5 text-erp-primary" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-erp-ink">
              {dict.common.auditTrail}
            </h2>
            {entityLabel ? (
              <p className="truncate text-xs text-erp-muted">{entityLabel}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={dict.actions.cancel}
            className="ms-auto rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-erp-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
              {error}
            </div>
          ) : loading ? (
            <p className="text-sm text-erp-muted">{dict.common.loading}</p>
          ) : entries.length === 0 ? (
            <p className="text-sm text-erp-muted">{dict.common.noData}</p>
          ) : (
            <ol className="ms-2 space-y-5 border-s-2 border-slate-200 ps-4">
              {entries.map((entry) => {
                const actor =
                  entry.actorName ?? entry.actorUserId ?? entry.actorId ?? 'system';
                const diffs = computeAuditFieldDiffs(entry.beforeData, entry.afterData);
                return (
                  <li key={entry.id} className="relative">
                    <span
                      className="absolute -start-[23px] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-erp-primary"
                      aria-hidden="true"
                    />
                    <div className="rounded-lg border border-erp-border bg-slate-50/70 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-xs font-semibold text-erp-primary">
                          {entry.action}
                        </span>
                        <time
                          dateTime={entry.createdAt}
                          className="font-mono text-[11px] tabular-nums text-erp-muted"
                        >
                          {entry.createdAt}
                        </time>
                      </div>

                      <p className="mt-1.5 text-xs text-slate-700">
                        <span className="font-semibold">{actor}</span>
                        {entry.correlationId ? (
                          <span className="ms-2 font-mono text-[11px] text-slate-400">
                            #{entry.correlationId}
                          </span>
                        ) : null}
                      </p>

                      {diffs.length > 0 ? (
                        <div className="mt-2.5 space-y-1.5 border-t border-erp-border pt-2.5">
                          {diffs.map((diff) => (
                            <div
                              key={diff.key}
                              className="grid grid-cols-3 gap-2 text-xs"
                            >
                              <span className="truncate font-mono font-medium text-slate-600">
                                {diff.key}
                              </span>
                              <span className="truncate font-mono text-rose-700 line-through">
                                {stringifyAuditValue(diff.before)}
                              </span>
                              <span className="truncate font-mono text-emerald-700">
                                {stringifyAuditValue(diff.after)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </aside>
    </div>
  );
}
