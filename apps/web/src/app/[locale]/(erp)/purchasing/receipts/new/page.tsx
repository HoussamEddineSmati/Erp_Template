'use client';

import { DocumentPageShellView } from '@/components/erp/DocumentPageShellView';
import { useLocaleBundle } from '@/lib/use-locale';

export default function ReceiptsNewPage() {
  const { locale, dict } = useLocaleBundle();
  return <DocumentPageShellView locale={locale} dict={dict} domain="purchasing" slug="receipts" />;
}
