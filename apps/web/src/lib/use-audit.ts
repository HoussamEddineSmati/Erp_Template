'use client';

import { useCallback, useState } from 'react';
import type { AuditLogEntryItem } from '@/components/erp/AuditTimelineDrawer';
import { apiGet } from './api-client';
import { getErrorMessage } from './use-api-query';

export interface AuditDrawerState {
  open: boolean;
  entries: AuditLogEntryItem[];
  loading: boolean;
  error: string | null;
  openDrawer: () => void;
  closeDrawer: () => void;
}

/** Lazy-loads `/audit/entity/:type/:id` the first time the drawer is opened (and on every re-open). */
export function useAuditDrawer(
  entityType: string,
  entityId: string | null,
  fallbackError: string,
): AuditDrawerState {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<AuditLogEntryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDrawer = useCallback(() => {
    setOpen(true);
    if (!entityId) {
      return;
    }
    setLoading(true);
    setError(null);
    apiGet<AuditLogEntryItem[]>(`/audit/entity/${entityType}/${entityId}`)
      .then((rows) => {
        setEntries(Array.isArray(rows) ? rows : []);
        setLoading(false);
      })
      .catch((err: unknown) => {
        setError(getErrorMessage(err, fallbackError));
        setLoading(false);
      });
  }, [entityType, entityId, fallbackError]);

  const closeDrawer = useCallback(() => setOpen(false), []);

  return { open, entries, loading, error, openDrawer, closeDrawer };
}
