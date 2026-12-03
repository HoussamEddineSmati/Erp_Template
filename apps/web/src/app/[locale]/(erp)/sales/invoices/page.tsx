'use client';

import { DocumentListScreen } from '@/components/erp/DocumentListScreen';
import { useLocaleBundle } from '@/lib/use-locale';

export default function InvoicesListPage() {
  const { locale, dict } = useLocaleBundle();
  return <DocumentListScreen locale={locale} dict={dict} domain="sales" slug="invoices" />;
}
