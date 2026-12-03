'use client';

import { DocumentListScreen } from '@/components/erp/DocumentListScreen';
import { useLocaleBundle } from '@/lib/use-locale';

export default function DebitNotesListPage() {
  const { locale, dict } = useLocaleBundle();
  return <DocumentListScreen locale={locale} dict={dict} domain="purchasing" slug="debit-notes" />;
}
