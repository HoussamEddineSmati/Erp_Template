'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ErpShell, type ErpBranchOption } from '@/components/erp/ErpShell';
import { useErpLocale } from '@/components/erp/ErpContext';
import { logoutSession, switchActiveBranch } from '@/lib/api-client';
import {
  getSession,
  getUserDisplayName,
  SESSION_CLEARED_EVENT,
  SESSION_STORAGE_KEY,
  updateSessionScope,
  type ErpSession,
} from '@/lib/auth';
import { buildLoginHref } from '@/lib/auth-redirect';
import { getDictionary, pickLocalized, switchLocalePath, type Locale } from '@/lib/i18n';
import { buildNavGroups } from '@/lib/nav';
import { getErrorMessage, useApiQuery } from '@/lib/use-api-query';

interface CompanyRow {
  id: string;
  nameEn: string;
  nameAr: string;
}

interface BranchRow extends ErpBranchOption {
  isActive?: boolean;
}

export default function ErpLayout({ children }: { children: ReactNode }) {
  const localeCtx = useErpLocale();
  const locale: Locale = localeCtx?.locale ?? 'en';
  const dict = localeCtx?.dict ?? getDictionary(locale);
  const dir = locale === 'ar' ? 'rtl' : 'ltr';

  const router = useRouter();
  const pathname = usePathname() ?? `/${locale}/dashboard`;

  const [mounted, setMounted] = useState(false);
  const [session, setSessionState] = useState<ErpSession | null>(null);
  const [scopeVersion, setScopeVersion] = useState(0);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const loggingOut = useRef(false);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  const sessionRef = useRef<ErpSession | null>(null);
  sessionRef.current = session;

  // Session lives in localStorage, so it is only read after mount (never during SSR).
  useEffect(() => {
    const current = getSession();
    if (!current) {
      router.replace(buildLoginHref(locale, pathRef.current));
    } else {
      setSessionState(current);
    }
    setMounted(true);
  }, [router, locale]);

  // Redirect to login when the session is cleared at runtime (failed token refresh,
  // final 401, logout in another tab).
  useEffect(() => {
    const redirectToLogin = () => {
      setSessionState(null);
      router.replace(
        loggingOut.current ? `/${locale}/login` : buildLoginHref(locale, pathRef.current),
      );
    };
    const onStorage = (event: StorageEvent) => {
      // key === null means storage.clear() in another tab.
      if (event.key !== SESSION_STORAGE_KEY && event.key !== null) {
        return;
      }
      const next = getSession();
      if (next === null) {
        redirectToLogin();
        return;
      }
      const prev = sessionRef.current;
      setSessionState(next);
      if (prev && (prev.user?.id !== next.user?.id || prev.companyId !== next.companyId)) {
        // Different identity/company: remount children so queries and permission checks re-run.
        setScopeVersion((v) => v + 1);
      }
    };
    window.addEventListener(SESSION_CLEARED_EVENT, redirectToLogin);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SESSION_CLEARED_EVENT, redirectToLogin);
      window.removeEventListener('storage', onStorage);
    };
  }, [router, locale]);

  const authed = mounted && session !== null;
  const branchesQuery = useApiQuery<BranchRow[]>('/org/branches', {
    enabled: authed,
    fallbackError: dict.pages.loadFailed,
  });
  const companiesQuery = useApiQuery<CompanyRow[]>('/org/companies', {
    enabled: authed,
    fallbackError: dict.pages.loadFailed,
  });

  const branchSwitchFailed = dict.pages.branchSwitchFailed;
  const navGroups = useMemo(() => buildNavGroups(locale, dict), [locale, dict]);

  const sessionBranchId = session?.branchId || session?.user?.defaultBranchId || '';
  const branches = useMemo<ErpBranchOption[]>(() => {
    const fetched = (branchesQuery.data ?? [])
      .filter((b) => b.isActive !== false)
      .map((b) => ({ id: b.id, code: b.code, nameEn: b.nameEn, nameAr: b.nameAr }));
    // When the session branch is not in the list (or /org/branches failed, e.g. 403),
    // still show it so the switcher never displays a different branch than the one in use.
    if (sessionBranchId !== '' && !fetched.some((b) => b.id === sessionBranchId)) {
      const short = sessionBranchId.slice(0, 8);
      return [{ id: sessionBranchId, code: short, nameEn: short, nameAr: short }, ...fetched];
    }
    return fetched;
  }, [branchesQuery.data, sessionBranchId]);

  const companyName = useMemo(() => {
    const match = (companiesQuery.data ?? []).find((c) => c.id === session?.companyId);
    return match ? pickLocalized(locale, match.nameEn, match.nameAr) : undefined;
  }, [companiesQuery.data, session?.companyId, locale]);

  const handleBranchChange = useCallback(async (branchId: string) => {
    if (!branchId) {
      return;
    }
    setSwitchError(null);
    try {
      const next = await switchActiveBranch(branchId);
      setSessionState(next ?? getSession());
      // Remount page content so every query re-runs under the new branch scope.
      setScopeVersion((v) => v + 1);
    } catch (err) {
      setSwitchError(getErrorMessage(err, branchSwitchFailed));
    }
  }, [branchSwitchFailed]);

  const handleSwitchLocale = useCallback(
    (nextLocale: Locale) => {
      updateSessionScope({ locale: nextLocale });
      router.push(switchLocalePath(pathname, nextLocale));
    },
    [pathname, router],
  );

  const handleLogout = useCallback(async () => {
    loggingOut.current = true;
    await logoutSession();
    router.replace(`/${locale}/login`);
  }, [router, locale]);

  if (!authed) {
    return (
      <div
        dir={dir}
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="flex min-h-screen items-center justify-center bg-erp-canvas text-sm text-erp-muted"
      >
        <span className="me-3 inline-block h-4 w-4 animate-spin rounded-full border-2 border-erp-primary border-t-transparent" />
        <span>{mounted ? dict.pages.sessionChecking : dict.common.loading}</span>
      </div>
    );
  }

  const activeBranchId = sessionBranchId;

  return (
    <ErpShell
      locale={locale}
      dict={dict}
      navGroups={navGroups}
      activePath={pathname}
      companyName={companyName}
      branches={branches}
      activeBranchId={activeBranchId}
      onBranchChange={(id) => void handleBranchChange(id)}
      userDisplayName={getUserDisplayName(session?.user, locale)}
      userPermissions={session?.user?.permissions}
      onSwitchLocale={handleSwitchLocale}
      onLogout={() => void handleLogout()}
    >
      {switchError ? (
        <div
          role="alert"
          className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {switchError}
        </div>
      ) : null}
      <div key={scopeVersion}>{children}</div>
    </ErpShell>
  );
}
