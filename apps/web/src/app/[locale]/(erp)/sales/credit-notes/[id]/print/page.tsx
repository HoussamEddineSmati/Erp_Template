'use client';

import { useParams } from 'next/navigation';
import { PrintPageFrame } from '@/components/erp/PrintPageFrame';
import { InvoicePrintTemplate } from '@/components/print/InvoicePrintTemplate';
import { canPrintDocuments, isPrintableStatus } from '@/lib/documents';
import { hasClientPermission } from '@/lib/auth';
import { usePrintableInvoice } from '@/lib/use-printable-invoice';
import { useLocaleBundle, useSession } from '@/lib/use-locale';

export default function SalesCreditNotePrintPage() {
  const { locale, dict } = useLocaleBundle();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const session = useSession();
  const forbidden =
    session !== null && !canPrintDocuments((code) => hasClientPermission(code, session));
  const state = usePrintableInvoice(id, dict.pages.documentNotFound);

  return (
    <PrintPageFrame
      dict={dict}
      backHref={`/${locale}/sales/credit-notes/${id}`}
      loading={state.loading}
      error={state.error}
      onRetry={state.refetch}
      notPosted={state.status !== null && !isPrintableStatus(state.status)}
      forbidden={forbidden}
    >
      {state.invoice ? <InvoicePrintTemplate locale={locale} dict={dict} invoice={state.invoice} /> : null}
    </PrintPageFrame>
  );
}
