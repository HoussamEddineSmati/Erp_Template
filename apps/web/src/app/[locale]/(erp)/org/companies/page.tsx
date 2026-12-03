'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { companyFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface CompanyRow {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  taxNumber: string | null;
  baseCurrencyCode: string;
  isActive: boolean;
}

export default function CompaniesPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('org:company:manage');

  const config = useMemo<ResourceCrudConfig<CompanyRow>>(
    () => ({
      title: dict.pages.companies,
      listPath: '/org/companies',
      columns: [
        codeColumn<CompanyRow>(dict),
        nameColumn<CompanyRow>(locale, dict),
        { key: 'taxNumber', header: dict.pages.taxNumber, render: (r) => r.taxNumber ?? '—' },
        { key: 'baseCurrencyCode', header: dict.pages.baseCurrency, render: (r) => r.baseCurrencyCode },
        activeColumn<CompanyRow>(dict),
      ],
      fields: companyFields(dict),
      createPath: '/org/companies',
      canCreate: canManage,
      canEdit: false,
    }),
    [locale, dict, canManage],
  );

  return <ResourceCrudPage<CompanyRow> locale={locale} dict={dict} config={config} />;
}
