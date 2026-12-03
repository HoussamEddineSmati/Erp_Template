'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { activeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { formatMoneyOrDash } from '@/lib/format';
import { itemFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface ItemRow {
  id: string;
  sku: string;
  nameEn: string;
  nameAr: string;
  itemType: 'STOCK' | 'SERVICE';
  salePrice: string;
  standardCost: string;
  isActive: boolean;
}

export default function ItemsPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('master_data:item:manage');

  const config = useMemo<ResourceCrudConfig<ItemRow>>(() => {
    const detailHref = (row: ItemRow) => `/${locale}/master-data/items/${row.id}`;
    return {
      title: dict.nav.items,
      listPath: '/master-data/items',
      paged: true,
      columns: [
        {
          key: 'sku',
          header: dict.fields.sku,
          render: (r) => (
            <Link
              href={detailHref(r)}
              onClick={(e) => e.stopPropagation()}
              className="font-mono text-xs font-semibold text-erp-primary hover:underline"
            >
              {r.sku}
            </Link>
          ),
        },
        nameColumn<ItemRow>(locale, dict),
        {
          key: 'itemType',
          header: dict.pages.itemType,
          render: (r) => (r.itemType === 'STOCK' ? dict.pages.typeStock : dict.pages.typeService),
        },
        {
          key: 'standardCost',
          header: dict.pages.standardCost,
          numeric: true,
          render: (r) => formatMoneyOrDash(r.standardCost, locale),
        },
        {
          key: 'salePrice',
          header: dict.pages.salePrice,
          numeric: true,
          render: (r) => formatMoneyOrDash(r.salePrice, locale),
        },
        activeColumn<ItemRow>(dict),
      ],
      fields: itemFields(locale, dict),
      createPath: '/master-data/items',
      updatePath: (row) => `/master-data/items/${row.id}`,
      detailHref,
      canCreate: canManage,
      canEdit: canManage,
    };
  }, [locale, dict, canManage]);

  return <ResourceCrudPage<ItemRow> locale={locale} dict={dict} config={config} />;
}
