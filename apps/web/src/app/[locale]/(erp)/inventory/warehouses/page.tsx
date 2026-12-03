'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { warehouseFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface WarehouseRow {
  id: string;
  branchId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  isDefault: boolean;
  isActive: boolean;
}

export default function WarehousesPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('inventory:warehouse:manage');

  const config = useMemo<ResourceCrudConfig<WarehouseRow>>(
    () => ({
      title: dict.nav.warehouses,
      listPath: '/inventory/warehouses',
      includeInactiveParam: true,
      columns: [
        codeColumn<WarehouseRow>(dict),
        nameColumn<WarehouseRow>(locale, dict),
        {
          key: 'isDefault',
          header: dict.pages.isDefault,
          render: (r) => (r.isDefault ? dict.common.yes : dict.common.no),
        },
        activeColumn<WarehouseRow>(dict),
      ],
      fields: warehouseFields(locale, dict),
      createPath: '/inventory/warehouses',
      updatePath: (row) => `/inventory/warehouses/${row.id}`,
      canCreate: canManage,
      canEdit: canManage,
    }),
    [locale, dict, canManage],
  );

  return <ResourceCrudPage<WarehouseRow> locale={locale} dict={dict} config={config} />;
}
