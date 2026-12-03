'use client';

import { useRef } from 'react';
import { useParams } from 'next/navigation';
import {
  PriceListItemsEditor,
  draftsToPayload,
  type PriceListItemDraft,
} from '@/components/erp/PriceListItemsEditor';
import { ResourceDetailPage } from '@/components/erp/ResourceDetailPage';
import { pickLocalized } from '@/lib/i18n';
import { priceListFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

export default function PriceListDetailPage() {
  const { locale, dict } = useLocaleBundle();
  const params = useParams<{ id: string }>();
  const id = params?.id ?? '';
  const canManage = useHasPermission('master_data:price_list:manage');
  const draftsRef = useRef<PriceListItemDraft[] | null>(null);

  return (
    <ResourceDetailPage
      locale={locale}
      dict={dict}
      id={id}
      recordPath={`/master-data/price-lists/${id}`}
      updatePath={`/master-data/price-lists/${id}`}
      fields={priceListFields(dict)}
      getTitle={(r) => pickLocalized(locale, r.nameEn as string, r.nameAr as string)}
      backHref={`/${locale}/master-data/price-lists`}
      entityType="price_list"
      // No server-side custom-field validation exists for price_list, so the section stays off.
      supportsCustomFields={false}
      canEdit={canManage}
      renderExtra={(record, markDirty) => (
        <PriceListItemsEditor
          locale={locale}
          dict={dict}
          initial={record.items}
          readOnly={!canManage}
          onChange={(drafts) => {
            draftsRef.current = drafts;
            markDirty();
          }}
        />
      )}
      getExtraPayload={() => (draftsRef.current ? { items: draftsToPayload(draftsRef.current) } : {})}
    />
  );
}
