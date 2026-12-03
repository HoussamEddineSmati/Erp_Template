'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { priceListFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface PriceListRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  currencyCode: string;
  priceListType: 'SALES' | 'PURCHASE';
  isDefault: boolean;
  isActive: boolean;
}

export default function PriceListsPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('master_data:price_list:manage');

  const config = useMemo<ResourceCrudConfig<PriceListRow>>(() => {
    const detailHref = (row: PriceListRow) => `/${locale}/master-data/price-lists/${row.id}`;
    return {
      title: dict.nav.priceLists,
      listPath: '/master-data/price-lists',
      paged: true,
      columns: [
        codeColumn<PriceListRow>(dict, detailHref),
        nameColumn<PriceListRow>(locale, dict),
        {
          key: 'priceListType',
          header: dict.pages.priceListType,
          render: (r) => (r.priceListType === 'SALES' ? dict.pages.typeSalesList : dict.pages.typePurchaseList),
        },
        { key: 'currencyCode', header: dict.fields.currency, render: (r) => r.currencyCode },
        {
          key: 'isDefault',
          header: dict.pages.isDefault,
          render: (r) => (r.isDefault ? dict.common.yes : dict.common.no),
        },
        activeColumn<PriceListRow>(dict),
      ],
      fields: priceListFields(dict),
      createPath: '/master-data/price-lists',
      detailHref,
      canCreate: canManage,
      canEdit: false,
    };
  }, [locale, dict, canManage]);

  return <ResourceCrudPage<PriceListRow> locale={locale} dict={dict} config={config} />;
}
