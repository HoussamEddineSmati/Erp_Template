'use client';

import { useParams } from 'next/navigation';
import { ResourceDetailPage } from '@/components/erp/ResourceDetailPage';
import { pickLocalized } from '@/lib/i18n';
import { partnerFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

export default function PartnerDetailPage() {
  const { locale, dict } = useLocaleBundle();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const canManage = useHasPermission('master_data:partner:manage');

  return (
    <ResourceDetailPage
      locale={locale}
      dict={dict}
      id={id}
      recordPath={`/master-data/partners/${id}`}
      updatePath={`/master-data/partners/${id}`}
      fields={partnerFields(locale, dict)}
      getTitle={(r) => pickLocalized(locale, r.nameEn as string, r.nameAr as string)}
      backHref={`/${locale}/master-data/partners`}
      entityType="partner"
      supportsCustomFields
      canEdit={canManage}
    />
  );
}
