import type { LoginDto } from '@erp/shared/dto';
import {
  clearSession,
  getSession,
  setSession,
  updateSessionScope,
  type ErpSession,
  type ErpUserProfile,
} from './auth';
import type { Locale } from './i18n';

export const DEFAULT_API_BASE_URL = 'http://localhost:4000/api/v1';

export function getApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
  if (configured && configured.length > 0) {
    return configured.replace(/\/+$/, '');
  }
  return DEFAULT_API_BASE_URL;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, message: string, code = 'API_ERROR', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function unwrapData<T>(payload: unknown): T {
  if (
    payload !== null &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    'data' in payload
  ) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  locale?: Locale;
  companyId?: string;
  branchId?: string;
  signal?: AbortSignal;
  skipAuth?: boolean;
  skipRefresh?: boolean;
  rawResponse?: boolean;
}

let refreshInFlight: Promise<ErpSession | null> | null = null;

async function performTokenRefresh(): Promise<ErpSession | null> {
  if (refreshInFlight) {
    return refreshInFlight;
  }

  refreshInFlight = (async () => {
    const current = getSession();
    if (!current?.refreshToken) {
      clearSession();
      return null;
    }

    try {
      const response = await fetch(`${getApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept-Language': current.locale,
          ...(current.companyId ? { 'X-Company-Id': current.companyId } : {}),
          ...(current.branchId ? { 'X-Branch-Id': current.branchId } : {}),
        },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      });

      if (!response.ok) {
        clearSession();
        return null;
      }

      const json = await response.json().catch(() => null);
      const data = unwrapData<{
        accessToken?: string;
        refreshToken?: string;
        user?: ErpUserProfile;
      }>(json);

      if (!data?.accessToken) {
        clearSession();
        return null;
      }

      const nextSession: ErpSession = {
        ...current,
        accessToken: data.accessToken,
        refreshToken: data.refreshToken ?? current.refreshToken,
        user: data.user ?? current.user,
      };
      setSession(nextSession);
      return nextSession;
    } catch {
      clearSession();
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();

  return refreshInFlight;
}

function normalizePath(path: string): string {
  if (path.startsWith('http://') || path.startsWith('https://')) {
    return path;
  }
  const clean = path.startsWith('/') ? path : `/${path}`;
  return `${getApiBaseUrl()}${clean}`;
}

async function parseErrorBody(response: Response): Promise<{
  message: string;
  code: string;
  details?: unknown;
}> {
  const text = await response.text().catch(() => '');
  if (!text) {
    return {
      message: response.statusText || `HTTP ${response.status}`,
      code: `HTTP_${response.status}`,
    };
  }
  try {
    const parsed = JSON.parse(text) as {
      message?: string | string[];
      error?: string;
      code?: string;
      errors?: unknown;
      details?: unknown;
    };
    const msg = Array.isArray(parsed.message)
      ? parsed.message.join('; ')
      : parsed.message ?? parsed.error ?? `HTTP ${response.status}`;
    return {
      message: msg,
      code: parsed.code ?? `HTTP_${response.status}`,
      details: parsed.errors ?? parsed.details ?? parsed,
    };
  } catch {
    return {
      message: text,
      code: `HTTP_${response.status}`,
    };
  }
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const session = getSession();
  const locale: Locale = options.locale ?? session?.locale ?? 'en';
  const companyId = options.companyId ?? session?.companyId;
  const branchId = options.branchId ?? session?.branchId;
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

  const headers: Record<string, string> = {
    'Accept-Language': locale,
    ...(companyId ? { 'X-Company-Id': companyId } : {}),
    ...(branchId ? { 'X-Branch-Id': branchId } : {}),
    ...(!options.skipAuth && session?.accessToken
      ? { Authorization: `Bearer ${session.accessToken}` }
      : {}),
    ...(!isFormData && options.body !== undefined
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...(options.headers ?? {}),
  };

  const url = normalizePath(path);
  const fetchInit: RequestInit = {
    method: options.method ?? 'GET',
    headers,
    signal: options.signal,
    body:
      options.body === undefined
        ? undefined
        : isFormData
          ? (options.body as FormData)
          : JSON.stringify(options.body),
  };

  let response = await fetch(url, fetchInit);

  const isAuthEndpoint =
    path.includes('/auth/login') || path.includes('/auth/refresh');

  if (
    response.status === 401 &&
    !options.skipAuth &&
    !options.skipRefresh &&
    !isAuthEndpoint &&
    session?.refreshToken
  ) {
    const refreshed = await performTokenRefresh();
    if (refreshed?.accessToken) {
      const retryHeaders: Record<string, string> = {
        ...headers,
        Authorization: `Bearer ${refreshed.accessToken}`,
      };
      response = await fetch(url, { ...fetchInit, headers: retryHeaders });
    }
  }

  if (!response.ok) {
    const errInfo = await parseErrorBody(response);
    throw new ApiError(response.status, errInfo.message, errInfo.code, errInfo.details);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return (await response.text()) as unknown as T;
  }

  const json = await response.json();
  return options.rawResponse ? (json as T) : unwrapData<T>(json);
}

export function apiGet<T>(path: string, options?: Omit<ApiRequestOptions, 'method' | 'body'>): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'GET' });
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'POST', body });
}

export function apiPut<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'PUT', body });
}

export function apiPatch<T>(
  path: string,
  body?: unknown,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'PATCH', body });
}

export function apiDelete<T>(
  path: string,
  options?: Omit<ApiRequestOptions, 'method'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'DELETE' });
}

export function apiUpload<T>(
  path: string,
  formData: FormData,
  options?: Omit<ApiRequestOptions, 'method' | 'body'>,
): Promise<T> {
  return apiRequest<T>(path, { ...options, method: 'POST', body: formData });
}

export interface LoginResponsePayload {
  accessToken: string;
  refreshToken: string;
  user: ErpUserProfile;
}

export const apiClient = {
  get: apiGet,
  post: apiPost,
  put: apiPut,
  patch: apiPatch,
  delete: apiDelete,
  upload: apiUpload,
  request: apiRequest,
  unwrapData,
};

export async function loginWithCredentials(
  dto: LoginDto,
  locale: Locale = 'en',
): Promise<ErpSession> {
  const payload = await apiPost<LoginResponsePayload>('/auth/login', dto, {
    locale,
    skipAuth: true,
    skipRefresh: true,
  });

  const session: ErpSession = {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken,
    companyId: payload.user.companyId,
    branchId: payload.user.activeBranchId ?? payload.user.defaultBranchId ?? '',
    locale: payload.user.preferredLocale ?? locale,
    user: payload.user,
  };
  setSession(session);
  return session;
}

export async function fetchMe(locale?: Locale): Promise<ErpUserProfile> {
  return apiGet<ErpUserProfile>('/auth/me', { locale });
}

export async function switchActiveBranch(branchId: string): Promise<ErpSession | null> {
  try {
    await apiPost('/auth/switch-branch', { branchId });
  } catch (err) {
    // Every API error (incl. 404 = branch not found, 400/403) must surface; only a
    // network failure (fetch TypeError) falls back to header-scoped switching.
    if (!(err instanceof TypeError)) {
      throw err;
    }
  }
  return updateSessionScope({ branchId });
}

export async function logoutSession(): Promise<void> {
  const session = getSession();
  if (session?.refreshToken) {
    await apiPost(
      '/auth/logout',
      { refreshToken: session.refreshToken },
      { skipRefresh: true },
    ).catch(() => undefined);
  }
  clearSession();
}
