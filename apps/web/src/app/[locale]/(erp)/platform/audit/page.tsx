'use client';

import { useState, type FormEvent } from 'react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import {
  endOfDayIso,
  startOfDayIso,
  formatDateTime,
  isUuid,
  toArray,
  withQuery,
} from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  Modal,
  PageFrame,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { AuditLogRow } from '@/features/finance-admin/types';

const PAGE_SIZE = 50;

interface Filters {
  entityType: string;
  action: string;
  entityId: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Filters = { entityType: '', action: '', entityId: '', from: '', to: '' };

function pretty(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export default function PlatformAuditPage() {
  const { locale, dir, dict, L, can, ready } = useFinance();
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AuditLogRow | null>(null);
  const allowed = can('audit:log:read');

  const idInvalid = draft.entityId.trim() !== '' && !isUuid(draft.entityId);
  const rangeInvalid = draft.from !== '' && draft.to !== '' && draft.from > draft.to;

  const path = withQuery('/audit', {
    page,
    pageSize: PAGE_SIZE,
    entityType: applied.entityType,
    action: applied.action,
    entityId: applied.entityId,
    from: applied.from === '' ? '' : startOfDayIso(applied.from),
    to: applied.to === '' ? '' : endOfDayIso(applied.to),
  });
  const list = useApiQuery<AuditLogRow[]>(ready && allowed ? path : null, L.loadFailed);
  const rows = toArray<AuditLogRow>(list.data);
  const hasNext = rows.length >= PAGE_SIZE;

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (idInvalid || rangeInvalid) {
      return;
    }
    setPage(1);
    setApplied(draft);
  };

  const columns: ReadonlyArray<ErpColumn<AuditLogRow>> = [
    { key: 'when', header: L.when, render: (r) => formatDateTime(r.createdAt, locale) },
    { key: 'entity', header: L.entityType, render: (r) => <span className="font-mono text-xs">{r.entityType}</span> },
    {
      key: 'entityId',
      header: L.entityId,
      render: (r) => (
        <span dir="ltr" className="font-mono text-xs">
          {r.entityId.slice(0, 8)}
        </span>
      ),
    },
    { key: 'action', header: L.action, render: (r) => <span className="font-semibold">{r.action}</span> },
    {
      key: 'actor',
      header: L.actor,
      render: (r) => (
        <span dir="ltr" className="font-mono text-xs">
          {r.actorUserId ? r.actorUserId.slice(0, 8) : ''}
        </span>
      ),
    },
  ];

  return (
    <PageFrame dir={dir} title={L.auditTitle} subtitle={L.auditSubtitle}>
      <form
        onSubmit={onSubmit}
        className="grid gap-3 rounded-xl border border-erp-border bg-erp-surface p-4 sm:grid-cols-2 lg:grid-cols-5"
        noValidate
      >
        <Field label={L.entityType} htmlFor="au-entity">
          <input
            id="au-entity"
            dir="ltr"
            className={inputClass}
            value={draft.entityType}
            onChange={(e) => setDraft({ ...draft, entityType: e.target.value })}
          />
        </Field>
        <Field label={L.action} htmlFor="au-action">
          <input
            id="au-action"
            dir="ltr"
            className={inputClass}
            value={draft.action}
            onChange={(e) => setDraft({ ...draft, action: e.target.value })}
          />
        </Field>
        <Field label={L.entityId} htmlFor="au-id" error={idInvalid ? L.invalidUuid : null}>
          <input
            id="au-id"
            dir="ltr"
            className={inputClass}
            value={draft.entityId}
            onChange={(e) => setDraft({ ...draft, entityId: e.target.value })}
          />
        </Field>
        <Field label={L.from} htmlFor="au-from">
          <input
            id="au-from"
            type="date"
            className={inputClass}
            value={draft.from}
            onChange={(e) => setDraft({ ...draft, from: e.target.value })}
          />
        </Field>
        <Field label={L.to} htmlFor="au-to" error={rangeInvalid ? L.invalidDateRange : null}>
          <input
            id="au-to"
            type="date"
            className={inputClass}
            value={draft.to}
            onChange={(e) => setDraft({ ...draft, to: e.target.value })}
          />
        </Field>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-5">
          <button type="submit" disabled={idInvalid || rangeInvalid} className={primaryButtonClass}>
            {L.apply}
          </button>
          <button
            type="button"
            className={secondaryButtonClass}
            onClick={() => {
              setDraft(EMPTY_FILTERS);
              setApplied(EMPTY_FILTERS);
              setPage(1);
            }}
          >
            {L.reset}
          </button>
        </div>
      </form>

      {ready && !allowed ? <EmptyBlock label={L.noPermission} /> : null}
      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<AuditLogRow>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={rows}
        getRowKey={(r) => r.id}
        loading={!ready || list.loading}
        onRowClick={setSelected}
        pageSize={Math.max(rows.length, 1)}
        emptyMessage={L.noResults}
      />

      <nav aria-label={L.page} className="flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={page <= 1 || list.loading}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          {L.prevPage}
        </button>
        <span className="text-erp-muted">
          {L.page} {page}
        </span>
        <button
          type="button"
          className={secondaryButtonClass}
          disabled={!hasNext || list.loading}
          onClick={() => setPage((p) => p + 1)}
        >
          {L.nextPage}
        </button>
      </nav>

      <Modal
        open={selected !== null}
        title={selected ? `${selected.entityType} - ${selected.action}` : ''}
        onClose={() => setSelected(null)}
        closeLabel={L.close}
        dir={dir}
        wide
        footer={
          <button type="button" onClick={() => setSelected(null)} className={secondaryButtonClass}>
            {L.hideDetails}
          </button>
        }
      >
        {selected ? (
          <div className="space-y-3 text-sm">
            <dl className="grid gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.entityId}</dt>
                <dd dir="ltr" className="font-mono text-xs">
                  {selected.entityId}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.when}</dt>
                <dd>{formatDateTime(selected.createdAt, locale)}</dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.correlationId}</dt>
                <dd dir="ltr" className="font-mono text-xs">
                  {selected.correlationId ?? ''}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-semibold text-erp-muted">{L.ipAddress}</dt>
                <dd dir="ltr" className="font-mono text-xs">
                  {selected.ipAddress ?? ''}
                </dd>
              </div>
            </dl>
            {selected.beforeData === null && selected.afterData === null ? (
              <p className="text-erp-muted">{L.noDetails}</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <h3 className="mb-1 text-xs font-bold text-slate-600">{L.before}</h3>
                  <pre dir="ltr" className="max-h-72 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">
                    {selected.beforeData ? pretty(selected.beforeData) : '-'}
                  </pre>
                </div>
                <div>
                  <h3 className="mb-1 text-xs font-bold text-slate-600">{L.after}</h3>
                  <pre dir="ltr" className="max-h-72 overflow-auto rounded-lg bg-slate-50 p-3 text-xs">
                    {selected.afterData ? pretty(selected.afterData) : '-'}
                  </pre>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </PageFrame>
  );
}
