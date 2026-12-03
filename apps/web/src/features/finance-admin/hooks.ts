'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useErpLocale } from '@/components/erp/ErpContext';
import { ApiError, apiGet } from '@/lib/api-client';
import { clearSession, getSession, hasClientPermission, type ErpSession } from '@/lib/auth';
import { getDictionary, getDirection, type ErpDictionary, type Locale } from '@/lib/i18n';
import { errorMessageOf } from './helpers';
import { getFinanceLabels, type FinanceAdminLabels } from './labels';

export interface FinanceContext {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  dict: ErpDictionary;
  L: FinanceAdminLabels;
  /** False until the browser session has been read (never touches storage during render). */
  ready: boolean;
  companyId: string;
  can: (permission: string) => boolean;
}

export function useFinance(): FinanceContext {
  const ctx = useErpLocale();
  const locale: Locale = ctx?.locale ?? 'en';
  const dict = ctx?.dict ?? getDictionary(locale);
  const [session, setSessionState] = useState<ErpSession | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setSessionState(getSession());
    setReady(true);
  }, []);

  const can = useCallback(
    (permission: string) => (ready && session ? hasClientPermission(permission, session) : false),
    [ready, session],
  );

  return useMemo(
    () => ({
      locale,
      dir: getDirection(locale),
      dict,
      L: getFinanceLabels(locale),
      ready,
      companyId: session?.companyId ?? '',
      can,
    }),
    [locale, dict, ready, can, session],
  );
}

export interface QueryState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

/**
 * Fetches `path` (relative to /api/v1) on mount and whenever the path changes.
 * Pass `null` to skip fetching (e.g. while a prerequisite filter is empty).
 */
export function useApiQuery<T>(path: string | null, fallbackError: string): QueryState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(path !== null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (path === null) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    apiGet<T>(path, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          // Final 401: end the session so the layout redirects to login.
          clearSession();
        }
        setError(errorMessageOf(err, fallbackError));
        setLoading(false);
      });
    return () => controller.abort();
    // fallbackError is a stable label string per locale
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  return { data, loading, error, reload };
}

/** Debounces a fast-changing value (search boxes). */
export function useDebounced<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const handle = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(handle);
  }, [value, delayMs]);
  return debounced;
}
