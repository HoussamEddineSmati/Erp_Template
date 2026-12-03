import { hasPermission, type DataScope, type PermissionCode } from '@erp/shared/permissions';
import type { Locale } from './i18n';

export const SESSION_STORAGE_KEY = 'erp.session.v1';
export const LOCALE_COOKIE_NAME = 'erp_locale';
export const BRANCH_COOKIE_NAME = 'erp_branch_id';
/** Dispatched on window whenever the session is cleared (logout / failed refresh). */
export const SESSION_CLEARED_EVENT = 'erp:session-cleared';

export interface ErpUserProfile {
  id: string;
  email: string;
  fullNameEn: string;
  fullNameAr: string;
  preferredLocale: Locale;
  companyId: string;
  defaultBranchId?: string | null;
  activeBranchId?: string | null;
  roles?: string[];
  permissions: string[];
  dataScope?: DataScope;
}

export interface ErpSession {
  accessToken: string;
  refreshToken: string;
  companyId: string;
  branchId: string;
  locale: Locale;
  user?: ErpUserProfile;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function setCookie(name: string, value: string, maxAgeSeconds = 60 * 60 * 24 * 30): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; path=/; max-age=${maxAgeSeconds}; SameSite=Lax`;
}

function clearCookie(name: string): void {
  if (typeof document === 'undefined') {
    return;
  }
  document.cookie = `${encodeURIComponent(name)}=; path=/; max-age=0; SameSite=Lax`;
}

export function getSession(): ErpSession | null {
  if (!isBrowser()) {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<ErpSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      typeof parsed.refreshToken !== 'string' ||
      typeof parsed.companyId !== 'string'
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      companyId: parsed.companyId,
      branchId: typeof parsed.branchId === 'string' ? parsed.branchId : '',
      locale: parsed.locale === 'ar' ? 'ar' : 'en',
      user: parsed.user,
    };
  } catch {
    return null;
  }
}

export function setSession(session: ErpSession): void {
  if (!isBrowser()) {
    return;
  }
  window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  setCookie(LOCALE_COOKIE_NAME, session.locale);
  if (session.branchId) {
    setCookie(BRANCH_COOKIE_NAME, session.branchId);
  }
}

export function updateSessionScope(scope: {
  companyId?: string;
  branchId?: string;
  locale?: Locale;
}): ErpSession | null {
  const current = getSession();
  if (!current) {
    if (scope.locale) {
      setCookie(LOCALE_COOKIE_NAME, scope.locale);
    }
    if (scope.branchId) {
      setCookie(BRANCH_COOKIE_NAME, scope.branchId);
    }
    return null;
  }

  const next: ErpSession = {
    ...current,
    companyId: scope.companyId ?? current.companyId,
    branchId: scope.branchId ?? current.branchId,
    locale: scope.locale ?? current.locale,
    user: current.user
      ? {
          ...current.user,
          companyId: scope.companyId ?? current.user.companyId,
          activeBranchId: scope.branchId ?? current.user.activeBranchId,
          preferredLocale: scope.locale ?? current.user.preferredLocale,
        }
      : undefined,
  };
  setSession(next);
  return next;
}

export function clearSession(): void {
  if (!isBrowser()) {
    return;
  }
  window.localStorage.removeItem(SESSION_STORAGE_KEY);
  clearCookie(BRANCH_COOKIE_NAME);
  window.dispatchEvent(new Event(SESSION_CLEARED_EVENT));
}

export function hasClientPermission(
  permission: PermissionCode | string,
  session?: ErpSession | null,
): boolean {
  const activeSession = session ?? getSession();
  const perms = activeSession?.user?.permissions ?? [];
  return hasPermission(perms, permission);
}

export function getUserDisplayName(
  user: ErpUserProfile | undefined,
  locale: Locale,
): string {
  if (!user) {
    return '';
  }
  if (locale === 'ar') {
    return user.fullNameAr?.trim() || user.fullNameEn?.trim() || user.email;
  }
  return user.fullNameEn?.trim() || user.fullNameAr?.trim() || user.email;
}
