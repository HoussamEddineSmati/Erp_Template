'use client';

import { useEffect, useState } from 'react';
import { useErpLocale } from '@/components/erp/ErpContext';
import { getSession, hasClientPermission, type ErpSession } from './auth';
import { getDictionary, type ErpDictionary, type Locale } from './i18n';

export interface LocaleBundle {
  locale: Locale;
  dict: ErpDictionary;
  dir: 'ltr' | 'rtl';
}

/** Locale/dictionary from the [locale] layout provider (falls back to EN). */
export function useLocaleBundle(): LocaleBundle {
  const ctx = useErpLocale();
  const locale: Locale = ctx?.locale ?? 'en';
  return {
    locale,
    dict: ctx?.dict ?? getDictionary(locale),
    dir: locale === 'ar' ? 'rtl' : 'ltr',
  };
}

/** Browser session, read after mount (null during SSR / first paint). */
export function useSession(): ErpSession | null {
  const [session, setSession] = useState<ErpSession | null>(null);
  useEffect(() => {
    setSession(getSession());
  }, []);
  return session;
}

/** True when the signed-in user holds the permission (false until mounted). */
export function useHasPermission(permission: string): boolean {
  const session = useSession();
  return session ? hasClientPermission(permission, session) : false;
}
