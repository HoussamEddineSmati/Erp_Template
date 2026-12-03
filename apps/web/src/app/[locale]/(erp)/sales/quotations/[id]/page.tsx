'use client';

import { useParams } from 'next/navigation';
import { DocumentPageShellView } from '@/components/erp/DocumentPageShellView';
import { useLocaleBundle } from '@/lib/use-locale';

export default function QuotationsDetailPage() {
  const { locale, dict } = useLocaleBundle();
  const params = useParams<{ id: string }>();
  return (
    <DocumentPageShellView
      locale={locale}
      dict={dict}
      domain="sales"
      slug="quotations"
      id={params?.id ?? ''}
    />
  );
}
