'use client';

import { todayIso } from '@/lib/format';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { DocumentPageShell } from '@/components/erp/DocumentPageShell';
import { apiPost } from '@/lib/api-client';
import {
  buildPaymentPayload,
  emptyPaymentDraft,
  errorMessageOf,
  validatePaymentDraft,
  type PaymentDraft,
} from '@/features/finance-admin/helpers';
import { useFinance } from '@/features/finance-admin/hooks';
import { PaymentForm } from '@/features/finance-admin/PaymentForm';
import { EmptyBlock } from '@/features/finance-admin/ui';
import type { PaymentEntry } from '@/features/finance-admin/types';

export default function NewPaymentPage() {
  const { locale, dir, dict, L, can, ready } = useFinance();
  const router = useRouter();
  const [draft, setDraft] = useState<PaymentDraft>(() => emptyPaymentDraft(''));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showIssues, setShowIssues] = useState(false);

  // The default date is set after mount so server and client markup stay identical.
  useEffect(() => {
    setDraft((d) => (d.paymentDate === '' ? { ...d, paymentDate: todayIso() } : d));
  }, []);

  const issues = validatePaymentDraft(draft);
  const base = `/${locale}/treasury/payments`;

  const save = async () => {
    setShowIssues(true);
    setError(null);
    if (issues.length > 0) {
      return;
    }
    setBusy(true);
    try {
      const created = await apiPost<PaymentEntry>(
        '/treasury/payments',
        buildPaymentPayload(draft, 'create'),
      );
      router.replace(`${base}/${created.id}`);
    } catch (err) {
      setError(errorMessageOf(err, L.saveFailed));
      setBusy(false);
    }
  };

  const allowed = can('treasury:payment:create');

  return (
    <DocumentPageShell
      locale={locale}
      dict={dict}
      title={L.newPaymentTitle}
      backHref={base}
      status="DRAFT"
      isBusy={busy}
      canSave={allowed}
      onSave={save}
      errorBanner={error}
    >
      <div dir={dir}>
        {ready && !allowed ? (
          <EmptyBlock label={L.noPermission} />
        ) : (
          <PaymentForm
            draft={draft}
            onChange={setDraft}
            readOnly={busy}
            issues={issues}
            showIssues={showIssues}
          />
        )}
      </div>
    </DocumentPageShell>
  );
}
