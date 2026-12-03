'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { apiPatch } from '@/lib/api-client';
import type { ErpDictionary, Locale } from '@/lib/i18n';
import {
  buildResourcePayload,
  initialValues,
  validateResourceValues,
  type ResourceErrors,
  type ResourceField,
  type ResourceValues,
} from '@/lib/resource-form';
import { useAuditDrawer } from '@/lib/use-audit';
import { getErrorMessage, useApiQuery } from '@/lib/use-api-query';
import { AuditTimelineDrawer } from './AuditTimelineDrawer';
import { CustomFieldsSection, type CustomFieldDefinitionItem } from './CustomFieldsSection';
import { DocumentPageShell } from './DocumentPageShell';
import { ErrorAlert, LoadingBlock, SuccessNote } from './Feedback';
import { ResourceFormFields, useFieldLookups } from './ResourceFormFields';

export interface ResourceDetailPageProps {
  locale: Locale;
  dict: ErpDictionary;
  id: string;
  /** GET path for the record. */
  recordPath: string;
  /** PATCH path (omit for read-only). */
  updatePath?: string;
  fields: ReadonlyArray<ResourceField>;
  getTitle: (record: Record<string, unknown>) => string;
  backHref: string;
  /** API entity type, e.g. `item` / `partner` (used for audit + custom fields). */
  entityType: string;
  supportsCustomFields?: boolean;
  canEdit: boolean;
  /** Extra section rendered below the form (e.g. price list items). */
  renderExtra?: (record: Record<string, unknown>, markDirty: () => void) => ReactNode;
  /** Extra PATCH body keys merged on save. */
  getExtraPayload?: () => Record<string, unknown>;
}

export function ResourceDetailPage({
  locale,
  dict,
  id,
  recordPath,
  updatePath,
  fields,
  getTitle,
  backHref,
  entityType,
  supportsCustomFields = false,
  canEdit,
  renderExtra,
  getExtraPayload,
}: ResourceDetailPageProps) {
  const record = useApiQuery<Record<string, unknown>>(recordPath, {
    fallbackError: dict.pages.loadFailed,
  });
  const definitions = useApiQuery<CustomFieldDefinitionItem[]>(
    supportsCustomFields ? `/custom-fields?entityType=${entityType}` : null,
  );
  const audit = useAuditDrawer(entityType, id, dict.pages.loadFailed);
  const { options } = useFieldLookups(fields);

  const [values, setValues] = useState<ResourceValues>({});
  const [customData, setCustomData] = useState<Record<string, unknown>>({});
  const [errors, setErrors] = useState<ResourceErrors>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (record.data) {
      setValues(initialValues(fields, record.data));
      const cd = record.data.customData;
      setCustomData(cd !== null && typeof cd === 'object' ? (cd as Record<string, unknown>) : {});
      setDirty(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.data]);

  const handleSave = async () => {
    setSubmitError(null);
    setNotice(null);
    const found = validateResourceValues(fields, values, 'update', {
      required: dict.validation.required,
      invalidDecimal: dict.validation.invalidDecimal,
      invalidInteger: dict.validation.invalidDecimal,
    });
    setErrors(found);
    if (Object.keys(found).length > 0 || !updatePath) {
      return;
    }
    const payload = buildResourcePayload(fields, values, 'update');
    if (supportsCustomFields) {
      payload.customData = customData;
    }
    if (getExtraPayload) {
      Object.assign(payload, getExtraPayload());
    }
    setSaving(true);
    try {
      await apiPatch(updatePath, payload);
      setNotice(dict.pages.saved);
      setDirty(false);
      record.refetch();
    } catch (err) {
      setSubmitError(getErrorMessage(err, dict.pages.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  if (record.loading && !record.data) {
    return <LoadingBlock dict={dict} />;
  }
  if (record.error || !record.data) {
    return <ErrorAlert message={record.error ?? dict.pages.loadFailed} dict={dict} onRetry={record.refetch} />;
  }

  const readOnly = !canEdit || !updatePath;

  return (
    <>
      <DocumentPageShell
        locale={locale}
        dict={dict}
        title={getTitle(record.data)}
        backHref={backHref}
        isDirty={dirty}
        isBusy={saving}
        canSave={!readOnly}
        onSave={readOnly ? undefined : () => void handleSave()}
        onOpenAudit={audit.openDrawer}
        errorBanner={submitError}
      >
        <div className="space-y-5">
          {notice ? <SuccessNote message={notice} /> : null}
          <section className="rounded-xl border border-erp-border bg-erp-surface p-5 shadow-sm">
            <ResourceFormFields
              locale={locale}
              dict={dict}
              fields={fields}
              values={values}
              errors={errors}
              lookups={options}
              mode="update"
              idPrefix="detail"
              disabled={readOnly || saving}
              onChange={(key, value) => {
                setValues((prev) => ({ ...prev, [key]: value }));
                setDirty(true);
              }}
            />
          </section>
          {renderExtra ? renderExtra(record.data, () => setDirty(true)) : null}
          {supportsCustomFields && definitions.data ? (
            <CustomFieldsSection
              locale={locale}
              dict={dict}
              definitions={definitions.data}
              value={customData}
              readOnly={readOnly}
              onChange={(next) => {
                setCustomData(next);
                setDirty(true);
              }}
            />
          ) : null}
        </div>
      </DocumentPageShell>
      <AuditTimelineDrawer
        locale={locale}
        dict={dict}
        open={audit.open}
        onClose={audit.closeDrawer}
        entries={audit.entries}
        loading={audit.loading}
        error={audit.error}
        entityLabel={getTitle(record.data)}
      />
    </>
  );
}
