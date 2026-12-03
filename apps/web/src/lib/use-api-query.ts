'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiGet } from './api-client';
import { clearSession } from './auth';

export function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) {
    return err.message && err.message.trim().length > 0 ? err.message : fallback;
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return fallback;
}

export interface ApiQueryState<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

export interface UseApiQueryOptions {
  /** When false the request is skipped and `loading` stays false. */
  enabled?: boolean;
  fallbackError?: string;
}

/**
 * Minimal GET hook with loading / error / data. Pass `null` as the path to skip.
 * Never touches browser storage during render (requests are issued from effects).
 */
export function useApiQuery<T>(
  path: string | null,
  options: UseApiQueryOptions = {},
): ApiQueryState<T> {
  const { enabled = true, fallbackError = 'Request failed' } = options;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled && path !== null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const fallbackRef = useRef(fallbackError);
  fallbackRef.current = fallbackError;

  useEffect(() => {
    if (!enabled || path === null) {
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    apiGet<T>(path, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }
        setData(result);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          // Final 401 (refresh failed or unavailable): end the session so the layout
          // redirects to login.
          clearSession();
        }
        setError(getErrorMessage(err, fallbackRef.current));
        setLoading(false);
      });
    return () => controller.abort();
  }, [path, enabled, nonce]);

  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  return { data, loading, error, refetch };
}
