'use client';

import { createContext, useContext, type ReactNode } from 'react';
import type { ErpDictionary, Locale } from '@/lib/i18n';

export interface ErpLocaleContextValue {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  dict: ErpDictionary;
}

const ErpLocaleContext = createContext<ErpLocaleContextValue | null>(null);

export interface ErpLocaleProviderProps {
  locale: Locale;
  dir: 'ltr' | 'rtl';
  dict: ErpDictionary;
  children: ReactNode;
}

export function ErpLocaleProvider({
  locale,
  dir,
  dict,
  children,
}: ErpLocaleProviderProps) {
  return (
    <ErpLocaleContext.Provider value={{ locale, dir, dict }}>
      {children}
    </ErpLocaleContext.Provider>
  );
}

export function useErpLocale(): ErpLocaleContextValue | null {
  return useContext(ErpLocaleContext);
}
