import { roundQty, toDecimal, type DecimalValue } from '@erp/shared/money';
import { formatMoneyDisplay, type Locale } from './i18n';

/** Builds `?a=1&b=2` from defined, non-empty params ('' is returned when none). */
export function buildQuery(
  params: Record<string, string | number | boolean | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    search.set(key, String(value));
  }
  const text = search.toString();
  return text.length > 0 ? `?${text}` : '';
}

/** Local calendar date as YYYY-MM-DD. */
export function todayIso(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, '0');
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** First 10 chars of an ISO date/timestamp, or '' when missing. */
export function toDateOnly(value: string | null | undefined): string {
  if (!value) {
    return '';
  }
  return value.slice(0, 10);
}

/** Decimal-safe money display that tolerates null/invalid input. */
export function formatMoneyOrDash(
  value: DecimalValue | null | undefined,
  locale: Locale,
  currencyCode?: string,
): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  try {
    return formatMoneyDisplay(value, locale, currencyCode);
  } catch {
    return '—';
  }
}

/** Quantity display (6dp storage) with trailing zeros trimmed, decimal-safe. */
export function formatQty(value: DecimalValue | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '—';
  }
  try {
    const fixed = roundQty(toDecimal(value));
    const trimmed = fixed.includes('.')
      ? fixed.replace(/0+$/, '').replace(/\.$/, '')
      : fixed;
    const negative = trimmed.startsWith('-');
    const unsigned = negative ? trimmed.slice(1) : trimmed;
    const [intPart = '0', fracPart] = unsigned.split('.');
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${negative ? '-' : ''}${grouped}${fracPart ? `.${fracPart}` : ''}`;
  } catch {
    return '—';
  }
}

/** True when the decimal string is a valid, strictly positive number. */
export function isPositiveDecimalString(value: string): boolean {
  try {
    return toDecimal(value.trim() === '' ? '0' : value).gt(0);
  } catch {
    return false;
  }
}
