'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { branchFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface BranchRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  isHeadquarters: boolean;
  phone: string | null;
  isActive: boolean;
}

export default function BranchesPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('org:branch:manage');

  const config = useMemo<ResourceCrudConfig<BranchRow>>(
    () => ({
      title: dict.pages.branches,
      listPath: '/org/branches',
      columns: [
        codeColumn<BranchRow>(dict),
        nameColumn<BranchRow>(locale, dict),
        {
          key: 'isHeadquarters',
          header: dict.pages.headquarters,
          render: (r) => (r.isHeadquarters ? dict.common.yes : dict.common.no),
        },
        { key: 'phone', header: dict.pages.phone, render: (r) => r.phone ?? '—' },
        activeColumn<BranchRow>(dict),
      ],
      fields: branchFields(dict),
      createPath: '/org/branches',
      canCreate: canManage,
      canEdit: false,
    }),
    [locale, dict, canManage],
  );

  return <ResourceCrudPage<BranchRow> locale={locale} dict={dict} config={config} />;
}
