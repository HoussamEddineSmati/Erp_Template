import { en, type ErpDictionary } from './en';
import { ar } from './ar';

export const SUPPORTED_LOCALES = ['en', 'ar'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export type { ErpDictionary };
export { en, ar };

const DICTIONARIES: Record<Locale, ErpDictionary> = {
  en,
  ar,
};

export function isLocale(value: string): value is Locale {
  return value === 'en' || value === 'ar';
}

export function getDirection(locale: Locale): 'ltr' | 'rtl' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

export function getDictionary(locale: Locale): ErpDictionary {
  return DICTIONARIES[locale];
}
