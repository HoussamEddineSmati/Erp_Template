'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { DocumentAction } from '@erp/shared/document-lifecycle';
import { apiPatch, apiPost } from '@/lib/api-client';
import { hasClientPermission } from '@/lib/auth';
import {
  buildDocumentPayload,
  canPrintDocuments,
  documentActionPath,
  documentOpenBalance,
  hasCreditedAmount,
  isBaseCurrency,
  isNoteDocType,
  itemsRestrictedToSource,
  linesOutsideSource,
  sourceCurrencyPatch,
  BASE_CURRENCY_RATE,
  findDocType,
  isPrintableStatus,
  recordToFormState,
  type CommercialDocumentRecord,
  type DocDomain,
  type DocumentFormState,
} from '@/lib/documents';
import { formatMoneyOrDash, todayIso } from '@/lib/format';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import { useAuditDrawer } from '@/lib/use-audit';
import { getErrorMessage, useApiQuery } from '@/lib/use-api-query';
import { useSession } from '@/lib/use-locale';
import { useDocumentLookups } from '@/lib/use-lookups';
import { AuditTimelineDrawer } from './AuditTimelineDrawer';
import { CustomFieldsSection, type CustomFieldDefinitionItem } from './CustomFieldsSection';
import { SourceDocumentPicker } from './SourceDocumentPicker';
import { DocumentPageShell, getAvailableDocumentActions } from './DocumentPageShell';
import {
  computeGridTotals,
  createEmptyLine,
  EditableLinesGrid,
  type EditableDocumentLine,
} from './EditableLinesGrid';
import {
  ErrorAlert,
  LoadingBlock,
  SuccessNote,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from './Feedback';
import { Modal } from './Modal';

interface CompanyRow {
  id: string;
  baseCurrencyCode: string;
}

export interface DocumentPageShellViewProps {
  locale: Locale;
  dict: ErpDictionary;
  domain: DocDomain;
  slug: string;
  /** Existing document id; omit for the "new" page. */
  id?: string;
}

function blankState(): DocumentFormState {
  return {
    partnerId: '',
    warehouseId: '',
    docDate: todayIso(),
    dueDate: '',
    currencyCode: '',
    exchangeRate: '',
    notes: '',
    supplierInvoiceNo: '',
    customData: {},
    sourceDocumentId: '',
    lines: [createEmptyLine('line-initial')],
  };
}

function Field({
  id,
  label,
  children,
  wide = false,
}: {
  id: string;
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? 'sm:col-span-2 lg:col-span-3' : ''}>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
      </label>
      <div className="mt-1">{children}</div>
    </div>
  );
}

export function DocumentPageShellView({
  locale,
  dict,
  domain,
  slug,
  id,
}: DocumentPageShellViewProps) {
  const router = useRouter();
  const session = useSession();
  const companyId = session?.companyId;
  const cfg = findDocType(domain, slug);
  const isNew = id === undefined;

  const lookups = useDocumentLookups(domain);
  const companies = useApiQuery<CompanyRow[]>('/org/companies');
  const definitions = useApiQuery<CustomFieldDefinitionItem[]>(
    cfg ? `/custom-fields?entityType=${cfg.entityType}` : null,
  );
  const docQuery = useApiQuery<CommercialDocumentRecord>(id ? `/${domain}/documents/${id}` : null, {
    fallbackError: dict.pages.documentNotFound,
  });
  const audit = useAuditDrawer(cfg?.entityType ?? 'sales_document', id ?? null, dict.pages.loadFailed);

  const [form, setForm] = useState<DocumentFormState>(blankState);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<DocumentAction | null>(null);
  const [actionText, setActionText] = useState('');

  useEffect(() => {
    if (docQuery.data) {
      setForm(recordToFormState(docQuery.data));
      setDirty(false);
    }
  }, [docQuery.data]);

  const baseCurrency =
    (companies.data ?? []).find((c) => c.id === companyId)?.baseCurrencyCode ??
    companies.data?.[0]?.baseCurrencyCode ??
    'SAR';
  const currencyCode = form.currencyCode || baseCurrency;
  const baseKnown = (companies.data ?? []).length > 0;
  const rateLocked = baseKnown && isBaseCurrency(currencyCode, baseCurrency);
  const noteWithSource = cfg !== undefined && isNoteDocType(cfg.docType) && form.sourceDocumentId !== '';

  const sourceQuery = useApiQuery<CommercialDocumentRecord>(
    form.sourceDocumentId !== '' ? `/${domain}/documents/${form.sourceDocumentId}` : null,
  );
  const sourceDoc =
    sourceQuery.data && sourceQuery.data.id === form.sourceDocumentId ? sourceQuery.data : null;
  const restrictToSource =
    cfg !== undefined && sourceDoc !== null && itemsRestrictedToSource(cfg.docType, sourceDoc.docType);
  const gridItems = useMemo(() => {
    if (!restrictToSource || !sourceDoc) {
      return lookups.items;
    }
    const allowed = new Set((sourceDoc.lines ?? []).map((l) => l.itemId));
    // Keep items already on a line visible so the select never shows a blank value.
    for (const line of form.lines) {
      if (line.itemId !== '') {
        allowed.add(line.itemId);
      }
    }
    return lookups.items.filter((it) => allowed.has(it.id));
  }, [restrictToSource, sourceDoc, lookups.items, form.lines]);
  const outsideSourceLines = useMemo(
    () => (restrictToSource && sourceDoc ? linesOutsideSource(form.lines, sourceDoc.lines ?? []) : []),
    [restrictToSource, sourceDoc, form.lines],
  );

  const status = docQuery.data?.status;
  const readOnly = !isNew && status !== undefined && status !== 'DRAFT';

  const partnerOptions = useMemo(() => {
    const wanted = domain === 'sales' ? 'CUSTOMER' : 'SUPPLIER';
    return lookups.partners.filter((p) => p.partnerType === wanted || p.partnerType === 'BOTH');
  }, [lookups.partners, domain]);

  const totals = useMemo(() => computeGridTotals(form.lines), [form.lines]);

  if (!cfg) {
    return <ErrorAlert message={dict.pages.documentNotFound} dict={dict} />;
  }

  const can = (code: string) => (session ? hasClientPermission(code, session) : false);
  const canPrint = canPrintDocuments(can);
  const canSave = !readOnly && can(isNew ? cfg.permissions.create : cfg.permissions.update);
  const canRun = (action: DocumentAction): boolean => {
    const perms = cfg.permissions;
    switch (action) {
      case 'SUBMIT':
        return can(perms.submit);
      case 'APPROVE':
      case 'REJECT':
        return can(perms.approve);
      case 'POST':
        return can(perms.post);
      case 'REVERSE':
        return can(perms.reverse);
      default:
        return false;
    }
  };

  const listHref = `/${locale}/${domain}/${slug}`;
  const title = dict.nav[cfg.navKey];

  const patchForm = (patch: Partial<DocumentFormState>) => {
    setForm((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const saveDocument = async (): Promise<boolean> => {
    setError(null);
    const built = buildDocumentPayload(form, {
      domain,
      docType: cfg.docType,
      mode: isNew ? 'create' : 'update',
      sourceRequired: cfg.sourceRequired,
      baseCurrency: baseKnown ? baseCurrency : undefined,
    });
    if (!built.ok) {
      setError(
        built.error === 'partnerRequired'
          ? dict.pages.partnerRequired
          : built.error === 'sourceRequired'
            ? dict.pages.sourceDocumentRequired
            : dict.pages.linesRequired,
      );
      return false;
    }
    setBusy(true);
    try {
      if (isNew) {
        const created = await apiPost<CommercialDocumentRecord>(`/${domain}/documents`, built.payload);
        router.replace(`/${locale}/${domain}/${slug}/${created.id}`);
      } else {
        await apiPatch(`/${domain}/documents/${id}`, built.payload);
        setNotice(dict.pages.documentSaved);
        setDirty(false);
        docQuery.refetch();
      }
      return true;
    } catch (err) {
      setError(getErrorMessage(err, dict.pages.saveFailed));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (action: DocumentAction) => {
    if (!id) {
      return;
    }
    setPendingAction(null);
    setError(null);
    setNotice(null);
    if (dirty) {
      const saved = await saveDocument();
      if (!saved) {
        return;
      }
    }
    setBusy(true);
    try {
      const text = actionText.trim();
      let body: Record<string, unknown> = {};
      if (action === 'REVERSE' && text !== '') {
        body = { reason: text };
      } else if ((action === 'SUBMIT' || action === 'APPROVE' || action === 'REJECT') && text !== '') {
        body = { comment: text };
      }
      await apiPost(documentActionPath(domain, id, action), body);
      setNotice(dict.pages.actionDone);
      setActionText('');
      docQuery.refetch();
    } catch (err) {
      setError(getErrorMessage(err, dict.pages.actionFailed));
    } finally {
      setBusy(false);
    }
  };

  if (isNew && session !== null && !can(cfg.permissions.create)) {
    return <ErrorAlert message={dict.pages.noPermission} dict={dict} />;
  }
  if (!isNew && docQuery.loading && !docQuery.data) {
    return <LoadingBlock dict={dict} />;
  }
  if (!isNew && (docQuery.error || !docQuery.data)) {
    return <ErrorAlert message={docQuery.error ?? dict.pages.documentNotFound} dict={dict} onRetry={docQuery.refetch} />;
  }

  const doc = docQuery.data;
  const showSupplierInvoiceNo = domain === 'purchasing' && (cfg.docType === 'BILL' || cfg.docType === 'DEBIT_NOTE');
  const outstanding =
    doc && (doc.status === 'POSTED' || doc.status === 'REVERSED') ? documentOpenBalance(doc) : null;
  const showCredited = !!doc && (doc.docType === 'INVOICE' || doc.docType === 'BILL') && hasCreditedAmount(doc);
  const partnerName = doc
    ? (() => {
        const p = lookups.partners.find((x) => x.id === doc.partnerId);
        return p ? pickLocalized(locale, p.nameEn, p.nameAr) : undefined;
      })()
    : undefined;

  const actionLabels: Record<DocumentAction, string> = {
    SUBMIT: dict.actions.submit,
    APPROVE: dict.actions.approve,
    REJECT: dict.actions.reject,
    POST: dict.actions.post,
    REVERSE: dict.actions.reverse,
  };

  return (
    <>
      <DocumentPageShell
        locale={locale}
        dict={dict}
        title={isNew ? `${dict.pages.newDocument} — ${title}` : title}
        subtitle={partnerName}
        docNumber={doc?.docNumber}
        status={status}
        backHref={listHref}
        isDirty={dirty}
        isBusy={busy}
        canSave={canSave}
        onSave={!canSave ? undefined : () => void saveDocument()}
        allowedActions={
          isNew ? [] : getAvailableDocumentActions(status).filter((action) => canRun(action))
        }
        onWorkflowAction={(action) => {
          setActionText('');
          // Post has no free-text input, run it right away.
          if (action === 'POST') {
            void runAction(action);
          } else {
            setPendingAction(action);
          }
        }}
        onPrint={
          cfg.supportsPrint && canPrint && isPrintableStatus(status) && id
            ? () => router.push(`/${locale}/${domain}/${slug}/${id}/print`)
            : undefined
        }
        onOpenAudit={isNew ? undefined : audit.openDrawer}
        errorBanner={error}
      >
        <div className="space-y-5">
          {notice ? <SuccessNote message={notice} /> : null}

          <section className="rounded-xl border border-erp-border bg-erp-surface p-5 shadow-sm">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field id="doc-partner" label={domain === 'sales' ? dict.fields.customer : dict.fields.supplier}>
                <select
                  id="doc-partner"
                  value={form.partnerId}
                  disabled={readOnly || busy}
                  onChange={(e) => patchForm({ partnerId: e.target.value, sourceDocumentId: '' })}
                  className={inputClass}
                >
                  <option value="">{dict.pages.select}</option>
                  {partnerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.code} — {pickLocalized(locale, p.nameEn, p.nameAr)}
                    </option>
                  ))}
                </select>
              </Field>
              {cfg.sourceDocTypes.length > 0 && (isNew || form.sourceDocumentId !== '') ? (
                <Field
                  id="doc-source"
                  label={`${dict.pages.sourceDocument}${cfg.sourceRequired ? ' *' : ''}`}
                >
                  <SourceDocumentPicker
                    dict={dict}
                    domain={domain}
                    cfg={cfg}
                    partnerId={form.partnerId}
                    value={form.sourceDocumentId}
                    disabled={readOnly || busy}
                    onChange={(sourceDocumentId, source) =>
                      patchForm({
                        sourceDocumentId,
                        ...(sourceDocumentId !== ''
                          ? (sourceCurrencyPatch(cfg.docType, source, baseKnown ? baseCurrency : undefined) ?? {})
                          : {}),
                      })
                    }
                  />
                </Field>
              ) : null}
              <Field id="doc-warehouse" label={dict.fields.warehouse}>
                <select
                  id="doc-warehouse"
                  value={form.warehouseId}
                  disabled={readOnly || busy}
                  onChange={(e) => patchForm({ warehouseId: e.target.value })}
                  className={inputClass}
                >
                  <option value="">{dict.pages.none}</option>
                  {lookups.warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.code} — {pickLocalized(locale, w.nameEn, w.nameAr)}
                    </option>
                  ))}
                </select>
              </Field>
              <Field id="doc-date" label={dict.fields.docDate}>
                <input
                  id="doc-date"
                  type="date"
                  dir="ltr"
                  value={form.docDate}
                  disabled={readOnly || busy}
                  onChange={(e) => patchForm({ docDate: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field id="doc-due" label={dict.fields.dueDate}>
                <input
                  id="doc-due"
                  type="date"
                  dir="ltr"
                  value={form.dueDate}
                  disabled={readOnly || busy}
                  onChange={(e) => patchForm({ dueDate: e.target.value })}
                  className={inputClass}
                />
              </Field>
              <Field id="doc-currency" label={dict.fields.currency}>
                <input
                  id="doc-currency"
                  dir="ltr"
                  maxLength={3}
                  value={form.currencyCode}
                  placeholder={baseCurrency}
                  disabled={readOnly || busy || noteWithSource}
                  aria-describedby={noteWithSource ? 'doc-currency-hint' : undefined}
                  onChange={(e) => {
                    const next = e.target.value.toUpperCase();
                    patchForm({
                      currencyCode: next,
                      ...(baseKnown && isBaseCurrency(next || baseCurrency, baseCurrency)
                        ? { exchangeRate: BASE_CURRENCY_RATE }
                        : {}),
                    });
                  }}
                  className={`${inputClass} text-start`}
                />
                {noteWithSource ? (
                  <p id="doc-currency-hint" className="mt-1 text-xs text-erp-muted">
                    {dict.pages.currencyLockedSource}
                  </p>
                ) : null}
              </Field>
              <Field id="doc-rate" label={dict.fields.exchangeRate}>
                <input
                  id="doc-rate"
                  dir="ltr"
                  inputMode="decimal"
                  value={rateLocked ? BASE_CURRENCY_RATE : form.exchangeRate}
                  placeholder="1.000000"
                  disabled={readOnly || busy || rateLocked || noteWithSource}
                  aria-describedby={rateLocked ? 'doc-rate-hint' : undefined}
                  onChange={(e) => patchForm({ exchangeRate: e.target.value })}
                  className={`${inputClass} text-start`}
                />
                {rateLocked ? (
                  <p id="doc-rate-hint" className="mt-1 text-xs text-erp-muted">
                    {dict.pages.currencyLockedBase}
                  </p>
                ) : null}
              </Field>
              {showSupplierInvoiceNo ? (
                <Field id="doc-supplier-inv" label={dict.pages.supplierInvoiceNo}>
                  <input
                    id="doc-supplier-inv"
                    dir="ltr"
                    value={form.supplierInvoiceNo}
                    disabled={readOnly || busy}
                    onChange={(e) => patchForm({ supplierInvoiceNo: e.target.value })}
                    className={`${inputClass} text-start`}
                  />
                </Field>
              ) : null}
              <Field id="doc-notes" label={dict.fields.notes} wide>
                <textarea
                  id="doc-notes"
                  rows={2}
                  value={form.notes}
                  disabled={readOnly || busy}
                  onChange={(e) => patchForm({ notes: e.target.value })}
                  className={inputClass}
                />
              </Field>
            </div>
          </section>

          {outsideSourceLines.length > 0 ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
            >
              {dict.pages.sourceLinesWarning}{' '}
              <span dir="ltr" className="font-semibold">
                {outsideSourceLines.join(', ')}
              </span>
            </div>
          ) : restrictToSource && !readOnly ? (
            <p className="text-xs text-erp-muted">{dict.pages.sourceItemsOnlyHint}</p>
          ) : null}

          {lookups.loading && lookups.items.length === 0 ? (
            <LoadingBlock dict={dict} />
          ) : (
            <EditableLinesGrid
              locale={locale}
              dict={dict}
              lines={form.lines}
              items={gridItems}
              uoms={lookups.uoms}
              taxRates={lookups.taxRates}
              currencyCode={currencyCode}
              readOnly={readOnly}
              onChange={(nextLines: EditableDocumentLine[]) => patchForm({ lines: nextLines })}
            />
          )}

          <section
            aria-label={dict.pages.totals}
            className="ms-auto w-full max-w-sm rounded-xl border border-erp-border bg-erp-surface p-4 text-sm shadow-sm"
          >
            <dl className="space-y-1.5">
              <div className="flex justify-between gap-4">
                <dt className="text-erp-muted">{dict.fields.subtotal}</dt>
                <dd className="tabular-nums">{formatMoneyOrDash(totals.subtotal, locale, currencyCode)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-erp-muted">{dict.pages.discountTotal}</dt>
                <dd className="tabular-nums">{formatMoneyOrDash(totals.discountTotal, locale, currencyCode)}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-erp-muted">{dict.pages.taxTotal}</dt>
                <dd className="tabular-nums">{formatMoneyOrDash(totals.taxTotal, locale, currencyCode)}</dd>
              </div>
              <div className="flex justify-between gap-4 border-t border-erp-border pt-2 text-base font-bold">
                <dt>{dict.fields.grandTotal}</dt>
                <dd className="tabular-nums">{formatMoneyOrDash(totals.grandTotal, locale, currencyCode)}</dd>
              </div>
              {doc && outstanding !== null ? (
                <>
                  <div className="flex justify-between gap-4">
                    <dt className="text-erp-muted">{dict.fields.paidAmount}</dt>
                    <dd className="tabular-nums">{formatMoneyOrDash(doc.paidAmount, locale, currencyCode)}</dd>
                  </div>
                  {showCredited ? (
                    <div className="flex justify-between gap-4">
                      <dt className="text-erp-muted">{dict.fields.creditedAmount}</dt>
                      <dd className="tabular-nums">
                        {formatMoneyOrDash(doc.creditedAmount ?? '0', locale, currencyCode)}
                      </dd>
                    </div>
                  ) : null}
                  <div className="flex justify-between gap-4">
                    <dt className="text-erp-muted">
                      {doc.docType === 'INVOICE' || doc.docType === 'BILL'
                        ? dict.pages.openBalance
                        : dict.pages.outstanding}
                    </dt>
                    <dd className="tabular-nums">{formatMoneyOrDash(outstanding, locale, currencyCode)}</dd>
                  </div>
                </>
              ) : null}
            </dl>
          </section>

          {definitions.data && definitions.data.length > 0 ? (
            <CustomFieldsSection
              locale={locale}
              dict={dict}
              definitions={definitions.data}
              value={form.customData}
              readOnly={readOnly}
              onChange={(next) => patchForm({ customData: next })}
            />
          ) : null}
        </div>
      </DocumentPageShell>

      {pendingAction ? (
        <Modal locale={locale} dict={dict} title={actionLabels[pendingAction]} onClose={() => setPendingAction(null)}>
          <div className="space-y-4">
            <label htmlFor="doc-action-text" className="block text-sm font-medium text-slate-700">
              {dict.pages.commentPrompt}
            </label>
            <textarea
              id="doc-action-text"
              rows={3}
              maxLength={500}
              value={actionText}
              onChange={(e) => setActionText(e.target.value)}
              className={inputClass}
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPendingAction(null)} className={secondaryButtonClass}>
                {dict.actions.cancel}
              </button>
              <button type="button" onClick={() => void runAction(pendingAction)} className={primaryButtonClass}>
                {dict.pages.confirm}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      <AuditTimelineDrawer
        locale={locale}
        dict={dict}
        open={audit.open}
        onClose={audit.closeDrawer}
        entries={audit.entries}
        loading={audit.loading}
        error={audit.error}
        entityLabel={doc?.docNumber}
      />
    </>
  );
}
