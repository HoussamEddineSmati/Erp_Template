import Link from 'next/link';
import { pickLocalized, type ErpDictionary, type Locale } from '@/lib/i18n';
import type { ErpColumn } from './ErpDataTable';
import { ActiveBadge } from './Feedback';

export function codeColumn<T extends { code: string }>(
  dict: ErpDictionary,
  href?: (row: T) => string,
): ErpColumn<T> {
  return {
    key: 'code',
    header: dict.fields.code,
    render: (row) =>
      href ? (
        <Link
          href={href(row)}
          className="font-mono text-xs font-semibold text-erp-primary hover:underline"
          onClick={(e) => e.stopPropagation()}
        >
          {row.code}
        </Link>
      ) : (
        <span className="font-mono text-xs">{row.code}</span>
      ),
  };
}

export function nameColumn<T extends { nameEn: string; nameAr: string }>(
  locale: Locale,
  dict: ErpDictionary,
): ErpColumn<T> {
  return {
    key: 'name',
    header: dict.fields.nameEn.replace(/\s*\(.*\)\s*$/, ''),
    render: (row) => pickLocalized(locale, row.nameEn, row.nameAr),
  };
}

export function activeColumn<T extends { isActive?: boolean }>(dict: ErpDictionary): ErpColumn<T> {
  return {
    key: 'isActive',
    header: dict.common.status,
    render: (row) => <ActiveBadge active={row.isActive !== false} dict={dict} />,
  };
}
