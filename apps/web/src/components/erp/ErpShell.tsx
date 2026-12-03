'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  Building2,
  Globe,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { hasPermission } from '@erp/shared/permissions';
import {
  getDirection,
  pickLocalized,
  switchLocalePath,
  type ErpDictionary,
  type Locale,
} from '@/lib/i18n';

export interface ErpNavItem {
  id: string;
  label: string;
  href: string;
  icon?: ReactNode;
  permission?: string;
  badge?: string | number;
}

export interface ErpNavGroup {
  id: string;
  label: string;
  items: ErpNavItem[];
}

export interface ErpBranchOption {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
}

export interface ErpShellProps {
  locale: Locale;
  dict: ErpDictionary;
  navGroups: ReadonlyArray<ErpNavGroup>;
  activePath: string;
  companyName?: string;
  branches?: ReadonlyArray<ErpBranchOption>;
  activeBranchId?: string;
  onBranchChange?: (branchId: string) => void;
  userDisplayName?: string;
  userPermissions?: ReadonlyArray<string>;
  onSwitchLocale?: (nextLocale: Locale) => void;
  onLogout?: () => void;
  headerActions?: ReactNode;
  children: ReactNode;
}

export function ErpShell({
  locale,
  dict,
  navGroups,
  activePath,
  companyName,
  branches,
  activeBranchId,
  onBranchChange,
  userDisplayName,
  userPermissions,
  onSwitchLocale,
  onLogout,
  headerActions,
  children,
}: ErpShellProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const dir = getDirection(locale);
  const nextLocale: Locale = locale === 'ar' ? 'en' : 'ar';
  const nextLocaleHref = switchLocalePath(activePath || `/${locale}`, nextLocale);

  const visibleGroups = navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (!item.permission || !userPermissions) {
          return true;
        }
        return hasPermission(userPermissions, item.permission);
      }),
    }))
    .filter((group) => group.items.length > 0);

  return (
    <div dir={dir} className="min-h-screen bg-erp-canvas text-erp-ink">
      {mobileNavOpen ? (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden no-print"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      <aside
        aria-label={dict.common.appName}
        className={`fixed inset-y-0 start-0 z-40 flex w-64 flex-col border-e border-erp-border bg-erp-surface transition-transform duration-200 lg:translate-x-0 no-print ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full rtl:translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-erp-border px-4">
          <Link
            href={`/${locale}/dashboard`}
            className="flex min-w-0 items-center gap-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary rounded-md"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-erp-primary text-xs font-bold text-white">
              ERP
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-erp-ink">
                {dict.common.appName}
              </p>
              {companyName ? (
                <p className="truncate text-xs text-erp-muted">{companyName}</p>
              ) : null}
            </div>
          </Link>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label={dict.actions.cancel}
            className="rounded-md p-1.5 text-erp-muted hover:bg-slate-100 lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {visibleGroups.map((group) => (
            <div key={group.id}>
              <p className="px-3 text-xs font-semibold uppercase tracking-wider text-slate-400 text-start">
                {group.label}
              </p>
              <ul className="mt-2 space-y-1">
                {group.items.map((item) => {
                  const isActive =
                    activePath === item.href ||
                    (item.href !== `/${locale}` &&
                      item.href !== `/${locale}/dashboard` &&
                      activePath.startsWith(`${item.href}/`));
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        onClick={() => setMobileNavOpen(false)}
                        aria-current={isActive ? 'page' : undefined}
                        className={`flex items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary ${
                          isActive
                            ? 'border-s-4 border-erp-primary bg-blue-50/70 text-erp-primary'
                            : 'text-slate-700 hover:bg-slate-100 hover:text-erp-ink'
                        }`}
                      >
                        {item.icon ? (
                          <span className="me-3 shrink-0" aria-hidden="true">
                            {item.icon}
                          </span>
                        ) : null}
                        <span className="min-w-0 flex-1 truncate text-start">
                          {item.label}
                        </span>
                        {item.badge !== undefined ? (
                          <span className="ms-2 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700 tabular-nums">
                            {item.badge}
                          </span>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        {userDisplayName ? (
          <div className="border-t border-erp-border p-3">
            <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-erp-ink">
                  {userDisplayName}
                </p>
                <p className="text-[11px] text-erp-muted">
                  {locale === 'ar' ? 'جلسة نشطة' : 'Authenticated'}
                </p>
              </div>
              {onLogout ? (
                <button
                  type="button"
                  onClick={onLogout}
                  aria-label={dict.common.logout}
                  title={dict.common.logout}
                  className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                >
                  <LogOut className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </aside>

      <div className="flex min-h-screen flex-col lg:ps-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-erp-border bg-erp-surface/95 px-4 backdrop-blur sm:px-6 no-print">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            aria-label={dict.common.appName}
            className="rounded-lg border border-erp-border p-2 text-slate-600 hover:bg-slate-100 lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
          </button>

          {branches && branches.length > 0 ? (
            <div className="flex items-center gap-2">
              <Building2 className="h-4 w-4 shrink-0 text-erp-muted" aria-hidden="true" />
              <label htmlFor="erp-branch-switcher" className="sr-only">
                {dict.common.switchBranch}
              </label>
              <select
                id="erp-branch-switcher"
                value={activeBranchId ?? ''}
                onChange={(e) => onBranchChange?.(e.target.value)}
                aria-label={dict.common.switchBranch}
                className="rounded-lg border border-erp-border bg-erp-surface px-2.5 py-1.5 text-sm text-erp-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.code} — {pickLocalized(locale, branch.nameEn, branch.nameAr)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <div className="ms-auto flex items-center gap-2">
            {headerActions}

            {onSwitchLocale ? (
              <button
                type="button"
                onClick={() => onSwitchLocale(nextLocale)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium text-erp-ink hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <Globe className="h-4 w-4 text-erp-muted" aria-hidden="true" />
                <span>{nextLocale === 'ar' ? dict.common.arabic : dict.common.english}</span>
              </button>
            ) : (
              <Link
                href={nextLocaleHref}
                className="inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium text-erp-ink hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <Globe className="h-4 w-4 text-erp-muted" aria-hidden="true" />
                <span>{nextLocale === 'ar' ? dict.common.arabic : dict.common.english}</span>
              </Link>
            )}

            {onLogout ? (
              <button
                type="button"
                onClick={onLogout}
                className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-erp-border bg-erp-surface px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
              >
                <LogOut className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
                <span>{dict.common.logout}</span>
              </button>
            ) : null}
          </div>
        </header>

        <main id="erp-main-content" className="flex-1 p-4 sm:p-6">
          {children}
        </main>
      </div>
    </div>
  );
}
