'use client';

import { useMemo } from 'react';
import { hasClientPermission } from '@/lib/auth';
import { useSession } from '@/lib/use-locale';
import {
  findDocTypeByApiType,
  isEligibleSourceDocument,
  type CommercialDocumentRecord,
  type DocDomain,
  type DocTypeConfig,
} from '@/lib/documents';
import { buildQuery } from '@/lib/format';
import type { ErpDictionary } from '@/lib/i18n';
import { extractItems } from '@/lib/resource-form';
import { useApiQuery } from '@/lib/use-api-query';
import { inputClass } from './Feedback';

export interface SourceDocumentPickerProps {
  dict: ErpDictionary;
  domain: DocDomain;
  cfg: DocTypeConfig;
  partnerId: string;
  value: string;
  disabled?: boolean;
  /** Receives the chosen id and (when listed) the full source record, e.g. for currency defaults. */
  onChange: (sourceDocumentId: string, source?: CommercialDocumentRecord) => void;
}

const MAX_SOURCE_TYPES = 3;

/** Lists eligible source documents (same partner, valid docType/status) for lineage. */
export function SourceDocumentPicker({
  dict,
  domain,
  cfg,
  partnerId,
  value,
  disabled = false,
  onChange,
}: SourceDocumentPickerProps) {
  const session = useSession();
  // Fixed number of query slots so hook order never changes between renders.
  const paths = Array.from({ length: MAX_SOURCE_TYPES }, (_, i) => {
    const docType = cfg.sourceDocTypes[i];
    const readable =
      docType !== undefined &&
      session !== null &&
      (() => {
        const perm = findDocTypeByApiType(domain, docType)?.readPermission;
        return perm !== undefined && hasClientPermission(perm, session);
      })();
    return docType && readable && partnerId !== ''
      ? `/${domain}/documents${buildQuery({ docType, partnerId, pageSize: 100 })}`
      : null;
  });
  const q0 = useApiQuery<unknown>(paths[0] ?? null, { fallbackError: dict.pages.loadFailed });
  const q1 = useApiQuery<unknown>(paths[1] ?? null, { fallbackError: dict.pages.loadFailed });
  const q2 = useApiQuery<unknown>(paths[2] ?? null, { fallbackError: dict.pages.loadFailed });

  const loading = q0.loading || q1.loading || q2.loading;
  const loadError = q0.error ?? q1.error ?? q2.error;

  const candidates = useMemo(() => {
    const all = [q0.data, q1.data, q2.data].flatMap((d) => extractItems<CommercialDocumentRecord>(d));
    return all.filter((row) => isEligibleSourceDocument(cfg, row, partnerId));
  }, [q0.data, q1.data, q2.data, cfg, partnerId]);

  const required = cfg.sourceRequired;
  const hasValue = value !== '';
  const known = candidates.some((c) => c.id === value);

  return (
    <div>
      <select
        id="doc-source"
        value={value}
        disabled={disabled || (partnerId === '' && !hasValue)}
        required={required}
        aria-required={required || undefined}
        aria-describedby="doc-source-hint"
        onChange={(e) => onChange(e.target.value, candidates.find((c) => c.id === e.target.value))}
        className={inputClass}
      >
        <option value="">{loading ? dict.common.loading : dict.pages.none}</option>
        {hasValue && !known ? <option value={value}>{value.slice(0, 8)}</option> : null}
        {candidates.map((row) => {
          const typeCfg = findDocTypeByApiType(domain, row.docType);
          const typeLabel = typeCfg ? dict.nav[typeCfg.navKey] : row.docType;
          return (
            <option key={row.id} value={row.id}>
              {row.docNumber} — {typeLabel} — {row.docDate.slice(0, 10)}
            </option>
          );
        })}
      </select>
      <p id="doc-source-hint" className="mt-1 text-xs text-erp-muted">
        {loadError
          ? loadError
          : !loading && partnerId !== '' && candidates.length === 0 && !hasValue
            ? dict.pages.noSourceDocuments
            : dict.pages.sourceDocumentHint}
      </p>
    </div>
  );
}
