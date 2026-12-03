'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { categoryFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface CategoryRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  parentId: string | null;
  isActive: boolean;
}

export default function CategoriesPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('master_data:item:manage');

  const config = useMemo<ResourceCrudConfig<CategoryRow>>(
    () => ({
      title: dict.nav.categories,
      listPath: '/master-data/categories',
      includeInactiveParam: true,
      columns: [
        codeColumn<CategoryRow>(dict),
        nameColumn<CategoryRow>(locale, dict),
        activeColumn<CategoryRow>(dict),
      ],
      fields: categoryFields(locale, dict),
      createPath: '/master-data/categories',
      updatePath: (row) => `/master-data/categories/${row.id}`,
      canCreate: canManage,
      canEdit: canManage,
    }),
    [locale, dict, canManage],
  );

  return <ResourceCrudPage<CategoryRow> locale={locale} dict={dict} config={config} />;
}
