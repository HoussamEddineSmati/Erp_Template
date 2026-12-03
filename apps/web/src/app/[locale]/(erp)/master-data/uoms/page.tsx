'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { uomFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface UomRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  isBase: boolean;
  isActive: boolean;
}

export default function UomsPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('master_data:uom:manage');

  const config = useMemo<ResourceCrudConfig<UomRow>>(
    () => ({
      title: dict.nav.uoms,
      listPath: '/master-data/uoms',
      includeInactiveParam: true,
      columns: [
        codeColumn<UomRow>(dict),
        nameColumn<UomRow>(locale, dict),
        {
          key: 'isBase',
          header: dict.pages.isBase,
          render: (r) => (r.isBase ? dict.common.yes : dict.common.no),
        },
        activeColumn<UomRow>(dict),
      ],
      fields: uomFields(dict),
      createPath: '/master-data/uoms',
      canCreate: canManage,
      canEdit: false,
    }),
    [locale, dict, canManage],
  );

  return <ResourceCrudPage<UomRow> locale={locale} dict={dict} config={config} />;
}
