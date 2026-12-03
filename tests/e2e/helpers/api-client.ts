import { expect } from 'vitest';
import { ERP_API_URL } from './env.js';

export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  data: T;
  rawText: string;
}

export interface SessionContext {
  accessToken?: string;
  refreshToken?: string;
  companyId?: string;
  branchId?: string;
  locale?: 'en' | 'ar';
}

export interface AuthPayload {
  accessToken?: string;
  refreshToken?: string;
  user?: {
    id?: string;
    email?: string;
    companyId?: string;
    branchId?: string;
    defaultBranchId?: string;
    roles?: unknown[];
    permissions?: string[];
  };
  companyId?: string;
  branchId?: string;
  data?: AuthPayload;
}

export class ErpApiClient {
  private readonly baseUrl: string;
  private context: SessionContext;
  private detectedPrefix: string | null = null;

  constructor(baseUrl = ERP_API_URL, initialContext: SessionContext = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.context = { locale: 'en', ...initialContext };
  }

  getContext(): Readonly<SessionContext> {
    return { ...this.context };
  }

  setScope(scope: { companyId?: string; branchId?: string }): void {
    if (scope.companyId !== undefined) {
      this.context.companyId = scope.companyId;
    }
    if (scope.branchId !== undefined) {
      this.context.branchId = scope.branchId;
    }
  }

  setLocale(locale: 'en' | 'ar'): void {
    this.context.locale = locale;
  }

  setTokens(tokens: { accessToken?: string; refreshToken?: string }): void {
    if (tokens.accessToken !== undefined) {
      this.context.accessToken = tokens.accessToken;
    }
    if (tokens.refreshToken !== undefined) {
      this.context.refreshToken = tokens.refreshToken;
    }
  }

  clearAuth(): void {
    delete this.context.accessToken;
    delete this.context.refreshToken;
  }

  async probePrefix(): Promise<string> {
    if (this.detectedPrefix !== null) {
      return this.detectedPrefix;
    }
    for (const candidate of ['', '/api', '/api/v1']) {
      try {
        const res = await fetch(`${this.baseUrl}${candidate}/health`, {
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok) {
          this.detectedPrefix = candidate;
          return candidate;
        }
      } catch {
        // Continue probing next prefix
      }
    }
    this.detectedPrefix = '';
    return '';
  }

  private async resolveUrl(route: string): Promise<string> {
    const normalized = route.startsWith('/') ? route : `/${route}`;
    if (normalized === '/health' || normalized.startsWith('/api/')) {
      return `${this.baseUrl}${normalized}`;
    }
    const prefix = await this.probePrefix();
    return `${this.baseUrl}${prefix}${normalized}`;
  }

  async request<T = unknown>(
    method: string,
    route: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<ApiResponse<T>> {
    const url = await this.resolveUrl(route);
    const headers = new Headers(extraHeaders);

    if (this.context.accessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.context.accessToken}`);
    }
    if (this.context.companyId && !headers.has('X-Company-Id')) {
      headers.set('X-Company-Id', this.context.companyId);
    }
    if (this.context.branchId && !headers.has('X-Branch-Id')) {
      headers.set('X-Branch-Id', this.context.branchId);
    }
    if (this.context.locale && !headers.has('Accept-Language')) {
      headers.set('Accept-Language', this.context.locale);
    }

    let requestBody: string | FormData | undefined;
    if (body !== undefined) {
      if (
        typeof FormData !== 'undefined' &&
        body instanceof FormData
      ) {
        requestBody = body;
      } else if (typeof body === 'string') {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        requestBody = body;
      } else {
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'application/json');
        }
        requestBody = JSON.stringify(body);
      }
    }

    const res = await fetch(url, {
      method,
      headers,
      body: requestBody,
      signal: AbortSignal.timeout(15_000),
    });

    const rawText = await res.text();
    const contentType = res.headers.get('content-type') ?? '';
    let data: unknown = rawText;

    if (rawText.length > 0 && (contentType.includes('application/json') || rawText.trim().startsWith('{') || rawText.trim().startsWith('['))) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = rawText;
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      data: data as T,
      rawText,
    };
  }

  get<T = unknown>(route: string, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
    return this.request<T>('GET', route, undefined, extraHeaders);
  }

  post<T = unknown>(route: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
    return this.request<T>('POST', route, body, extraHeaders);
  }

  put<T = unknown>(route: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
    return this.request<T>('PUT', route, body, extraHeaders);
  }

  patch<T = unknown>(route: string, body?: unknown, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
    return this.request<T>('PATCH', route, body, extraHeaders);
  }

  delete<T = unknown>(route: string, extraHeaders?: Record<string, string>): Promise<ApiResponse<T>> {
    return this.request<T>('DELETE', route, undefined, extraHeaders);
  }

  async login(email: string, password: string): Promise<ApiResponse<AuthPayload>> {
    const res = await this.post<AuthPayload>('/auth/login', { email, password });
    if (res.ok && res.data && typeof res.data === 'object') {
      const payload = res.data.data ?? res.data;
      if (payload.accessToken) {
        this.context.accessToken = payload.accessToken;
      }
      if (payload.refreshToken) {
        this.context.refreshToken = payload.refreshToken;
      }
      const companyId = payload.companyId ?? payload.user?.companyId;
      const branchId = payload.branchId ?? payload.user?.branchId ?? payload.user?.defaultBranchId;
      if (companyId) {
        this.context.companyId = companyId;
      }
      if (branchId) {
        this.context.branchId = branchId;
      }
    }
    return res;
  }

  async refresh(refreshToken = this.context.refreshToken): Promise<ApiResponse<AuthPayload>> {
    const res = await this.post<AuthPayload>('/auth/refresh', { refreshToken });
    if (res.ok && res.data && typeof res.data === 'object') {
      const payload = res.data.data ?? res.data;
      if (payload.accessToken) {
        this.context.accessToken = payload.accessToken;
      }
      if (payload.refreshToken) {
        this.context.refreshToken = payload.refreshToken;
      }
    }
    return res;
  }
}

export function unwrapData<T = unknown>(res: ApiResponse<unknown>): T {
  if (res.data && typeof res.data === 'object' && 'data' in res.data) {
    return (res.data as { data: T }).data;
  }
  return res.data as T;
}

export function assertStatus(
  res: ApiResponse<unknown>,
  expected: number | number[],
  context = 'API request',
): void {
  const allowed = Array.isArray(expected) ? expected : [expected];
  expect(
    allowed,
    `${context}: expected HTTP ${allowed.join('/')} but got ${res.status} — body: ${res.rawText.slice(0, 500)}`,
  ).toContain(res.status);
}

export function assertErrorEnvelope(
  res: ApiResponse<unknown>,
  expectedStatuses: number[],
  context = 'Negative API assertion',
): void {
  assertStatus(res, expectedStatuses, context);
  expect(res.ok, `${context}: expected non-2xx response`).toBe(false);
  expect(res.rawText.length, `${context}: expected non-empty error body`).toBeGreaterThan(0);

  if (typeof res.data === 'object' && res.data !== null) {
    const body = res.data as Record<string, unknown>;
    const hasMessage = 'message' in body || 'error' in body || 'errors' in body;
    expect(hasMessage, `${context}: expected structured error envelope`).toBe(true);
    expect(body).not.toHaveProperty('stack');
  }

  expect(res.rawText).not.toMatch(/\bat\s+[A-Za-z0-9_$.]+\s+\(.*:\d+:\d+\)/);
  expect(res.rawText).not.toMatch(/SELECT\s+.+\s+FROM\s+/i);
}
