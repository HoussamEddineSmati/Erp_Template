'use client';

import type { ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Search,
} from 'lucide-react';
import { getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';

export interface ErpColumn<T> {
  key: string;
  header: string;
  align?: 'start' | 'end' | 'center';
  sortable?: boolean;
  numeric?: boolean;
  render: (row: T) => ReactNode;
  widthClass?: string;
}

export interface ErpDataTableProps<T> {
  locale: Locale;
  dict: ErpDictionary;
  columns: ReadonlyArray<ErpColumn<T>>;
  rows: ReadonlyArray<T>;
  getRowKey: (row: T) => string;
  loading?: boolean;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  toolbarActions?: ReactNode;
  rowActions?: (row: T) => ReactNode;
  onRowClick?: (row: T) => void;
  sortKey?: string;
  sortDir?: 'asc' | 'desc';
  onSortChange?: (key: string) => void;
  page?: number;
  pageSize?: number;
  totalRows?: number;
  onPageChange?: (nextPage: number) => void;
  emptyMessage?: string;
}

function resolveAlignmentClass(align?: 'start' | 'end' | 'center', numeric?: boolean): string {
  if (align === 'center') {
    return 'text-center';
  }
  if (align === 'end' || (align === undefined && numeric)) {
    return 'text-end';
  }
  return 'text-start';
}

export function ErpDataTable<T>({
  locale,
  dict,
  columns,
  rows,
  getRowKey,
  loading = false,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  toolbarActions,
  rowActions,
  onRowClick,
  sortKey,
  sortDir = 'asc',
  onSortChange,
  page = 1,
  pageSize = 20,
  totalRows,
  onPageChange,
  emptyMessage,
}: ErpDataTableProps<T>) {
  const dir = getDirection(locale);
  const totalCount = totalRows ?? rows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / Math.max(1, pageSize)));
  const hasToolbar = Boolean(onSearchChange || toolbarActions);

  return (
    <div
      dir={dir}
      className="rounded-xl border border-erp-border bg-erp-surface shadow-sm"
    >
      {hasToolbar ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-erp-border p-4">
          {onSearchChange ? (
            <div className="relative w-full max-w-xs">
              <Search
                className="pointer-events-none absolute top-1/2 start-3 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchValue ?? ''}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={searchPlaceholder ?? dict.common.search}
                aria-label={dict.common.search}
                className="w-full rounded-lg border border-erp-border bg-erp-surface ps-9 pe-3 py-2 text-sm text-erp-ink placeholder:text-slate-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              />
            </div>
          ) : null}

          {toolbarActions ? (
            <div className="ms-auto flex flex-wrap items-center gap-2">
              {toolbarActions}
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-erp-border text-sm">
          <thead className="bg-slate-50">
            <tr>
              {columns.map((col) => {
                const alignClass = resolveAlignmentClass(col.align, col.numeric);
                const isSorted = sortKey === col.key;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    className={`px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-600 ${alignClass} ${col.widthClass ?? ''}`}
                  >
                    {col.sortable && onSortChange ? (
                      <button
                        type="button"
                        onClick={() => onSortChange(col.key)}
                        className="inline-flex items-center gap-1 font-semibold text-slate-700 hover:text-erp-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary rounded"
                      >
                        <span>{col.header}</span>
                        {isSorted ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                          )
                        ) : null}
                      </button>
                    ) : (
                      col.header
                    )}
                  </th>
                );
              })}
              {rowActions ? (
                <th
                  scope="col"
                  className="px-4 py-3 text-end text-xs font-semibold uppercase tracking-wider text-slate-600"
                >
                  {dict.common.actions}
                </th>
              ) : null}
            </tr>
          </thead>

          <tbody className="divide-y divide-erp-border bg-erp-surface">
            {loading ? (
              Array.from({ length: 4 }).map((_, idx) => (
                <tr key={`skeleton-${idx}`} aria-busy="true">
                  {columns.map((col) => (
                    <td key={col.key} className="px-4 py-3.5">
                      <div className="h-4 w-3/4 animate-pulse rounded bg-slate-200" />
                    </td>
                  ))}
                  {rowActions ? (
                    <td className="px-4 py-3.5 text-end">
                      <div className="ms-auto h-4 w-16 animate-pulse rounded bg-slate-200" />
                    </td>
                  ) : null}
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td
                  colSpan={columns.length + (rowActions ? 1 : 0)}
                  className="px-4 py-10 text-center text-sm text-erp-muted"
                >
                  {emptyMessage ?? dict.common.noData}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const key = getRowKey(row);
                return (
                  <tr
                    key={key}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onRowClick(row);
                            }
                          }
                        : undefined
                    }
                    tabIndex={onRowClick ? 0 : undefined}
                    className={
                      onRowClick
                        ? 'cursor-pointer transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:bg-blue-50/50'
                        : 'hover:bg-slate-50/60'
                    }
                  >
                    {columns.map((col) => {
                      const alignClass = resolveAlignmentClass(col.align, col.numeric);
                      return (
                        <td
                          key={col.key}
                          className={`px-4 py-3 text-erp-ink ${alignClass} ${
                            col.numeric ? 'tabular-nums font-mono text-[13px]' : ''
                          }`}
                        >
                          {col.render(row)}
                        </td>
                      );
                    })}
                    {rowActions ? (
                      <td
                        className="px-4 py-3 text-end"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {rowActions(row)}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {onPageChange ? (
        <div className="flex items-center justify-between border-t border-erp-border px-4 py-3 text-xs text-erp-muted">
          <span className="tabular-nums">
            {dict.print.pageOf} {page} / {totalPages} ({totalCount})
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => onPageChange(Math.max(1, page - 1))}
              aria-label={dict.common.back}
              className="rounded-md border border-erp-border p-1.5 text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
            >
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => onPageChange(Math.min(totalPages, page + 1))}
              aria-label={locale === 'ar' ? 'التالي' : 'Next'}
              className="rounded-md border border-erp-border p-1.5 text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
            >
              <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
