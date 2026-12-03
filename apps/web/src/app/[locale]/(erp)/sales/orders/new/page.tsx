'use client';

import { DocumentPageShellView } from '@/components/erp/DocumentPageShellView';
import { useLocaleBundle } from '@/lib/use-locale';

export default function SalesOrdersNewPage() {
  const { locale, dict } = useLocaleBundle();
  return <DocumentPageShellView locale={locale} dict={dict} domain="sales" slug="orders" />;
}
