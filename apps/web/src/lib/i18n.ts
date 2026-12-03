import {
  SUPPORTED_LOCALES,
  ar,
  en,
  getDictionary,
  getDirection,
  isLocale,
  type ErpDictionary,
  type Locale,
} from '@erp/shared/i18n';
import { roundMoney, type DecimalValue } from '@erp/shared/money';

export {
  SUPPORTED_LOCALES,
  ar,
  en,
  getDictionary,
  getDirection,
  isLocale,
  type ErpDictionary,
  type Locale,
};

export interface LocalizedLabelItem {
  nameEn?: string | null;
  nameAr?: string | null;
  labelEn?: string | null;
  labelAr?: string | null;
  titleEn?: string | null;
  titleAr?: string | null;
}

export function pickLocalized(
  locale: Locale,
  enText: string | null | undefined,
  arText: string | null | undefined,
): string {
  const enTrimmed = enText?.trim() ?? '';
  const arTrimmed = arText?.trim() ?? '';
  if (locale === 'ar') {
    return arTrimmed.length > 0 ? arTrimmed : enTrimmed;
  }
  return enTrimmed.length > 0 ? enTrimmed : arTrimmed;
}

export function pickLocalizedName(
  locale: Locale,
  item: LocalizedLabelItem | null | undefined,
): string {
  if (!item) {
    return '';
  }
  if (item.nameEn !== undefined || item.nameAr !== undefined) {
    return pickLocalized(locale, item.nameEn, item.nameAr);
  }
  if (item.labelEn !== undefined || item.labelAr !== undefined) {
    return pickLocalized(locale, item.labelEn, item.labelAr);
  }
  return pickLocalized(locale, item.titleEn, item.titleAr);
}

/**
 * Formats a decimal monetary value without converting to IEEE-754 binary float.
 * Preserves exact 4-decimal rounding via `@erp/shared/money` (`decimal.js`).
 */
export function formatMoneyDisplay(
  value: DecimalValue,
  locale: Locale = 'en',
  currencyCode?: string,
): string {
  const fixed = roundMoney(value);
  const isNegative = fixed.startsWith('-');
  const unsigned = isNegative ? fixed.slice(1) : fixed;
  const [intPart = '0', decPart = '0000'] = unsigned.split('.');
  const groupedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const formattedNumber = `${isNegative ? '-' : ''}${groupedInt}.${decPart}`;

  if (!currencyCode || currencyCode.trim().length === 0) {
    return formattedNumber;
  }
  const code = currencyCode.trim().toUpperCase();
  return locale === 'ar' ? `${formattedNumber} ${code}` : `${code} ${formattedNumber}`;
}

export function switchLocalePath(pathname: string, targetLocale: Locale): string {
  const normalized = pathname.trim().length === 0 ? '/' : pathname.trim();
  const hashIndex = normalized.indexOf('#');
  const withoutHash = hashIndex === -1 ? normalized : normalized.slice(0, hashIndex);
  const hashPart = hashIndex === -1 ? undefined : normalized.slice(hashIndex + 1);

  const queryIndex = withoutHash.indexOf('?');
  const cleanPath = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? undefined : withoutHash.slice(queryIndex + 1);

  const segments = cleanPath.split('/').filter(Boolean);
  if (segments.length > 0 && isLocale(segments[0] ?? '')) {
    segments[0] = targetLocale;
  } else {
    segments.unshift(targetLocale);
  }

  let next = `/${segments.join('/')}`;
  if (queryPart !== undefined && queryPart.length > 0) {
    next += `?${queryPart}`;
  }
  if (hashPart !== undefined && hashPart.length > 0) {
    next += `#${hashPart}`;
  }
  return next;
}
