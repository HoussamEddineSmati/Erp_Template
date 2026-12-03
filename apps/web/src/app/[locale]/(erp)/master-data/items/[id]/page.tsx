'use client';

import { useParams } from 'next/navigation';
import { ResourceDetailPage } from '@/components/erp/ResourceDetailPage';
import { pickLocalized } from '@/lib/i18n';
import { itemFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

export default function ItemDetailPage() {
  const { locale, dict } = useLocaleBundle();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const canManage = useHasPermission('master_data:item:manage');

  return (
    <ResourceDetailPage
      locale={locale}
      dict={dict}
      id={id}
      recordPath={`/master-data/items/${id}`}
      updatePath={`/master-data/items/${id}`}
      fields={itemFields(locale, dict)}
      getTitle={(r) => pickLocalized(locale, r.nameEn as string, r.nameAr as string)}
      backHref={`/${locale}/master-data/items`}
      entityType="item"
      supportsCustomFields
      canEdit={canManage}
    />
  );
}
