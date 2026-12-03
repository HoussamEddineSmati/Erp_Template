'use client';

import { useMemo } from 'react';
import { activeColumn, codeColumn, nameColumn } from '@/components/erp/columns';
import { ResourceCrudPage, type ResourceCrudConfig } from '@/components/erp/ResourceCrudPage';
import { formatMoneyOrDash } from '@/lib/format';
import { partnerFields } from '@/lib/resource-configs';
import { useHasPermission, useLocaleBundle } from '@/lib/use-locale';

interface PartnerRow {
  id: string;
  code: string;
  partnerType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  nameEn: string;
  nameAr: string;
  email: string | null;
  phone: string | null;
  creditLimit: string;
  isActive: boolean;
}

export default function PartnersPage() {
  const { locale, dict } = useLocaleBundle();
  const canManage = useHasPermission('master_data:partner:manage');

  const config = useMemo<ResourceCrudConfig<PartnerRow>>(() => {
    const typeLabels: Record<string, string> = {
      CUSTOMER: dict.pages.typeCustomer,
      SUPPLIER: dict.pages.typeSupplier,
      BOTH: dict.pages.typeBoth,
    };
    const detailHref = (row: PartnerRow) => `/${locale}/master-data/partners/${row.id}`;
    return {
      title: dict.nav.partners,
      listPath: '/master-data/partners',
      paged: true,
      columns: [
        codeColumn<PartnerRow>(dict, detailHref),
        nameColumn<PartnerRow>(locale, dict),
        {
          key: 'partnerType',
          header: dict.pages.partnerType,
          render: (r) => typeLabels[r.partnerType] ?? r.partnerType,
        },
        { key: 'email', header: dict.pages.email, render: (r) => r.email ?? '—' },
        { key: 'phone', header: dict.pages.phone, render: (r) => r.phone ?? '—' },
        {
          key: 'creditLimit',
          header: dict.pages.creditLimit,
          numeric: true,
          render: (r) => formatMoneyOrDash(r.creditLimit, locale),
        },
        activeColumn<PartnerRow>(dict),
      ],
      fields: partnerFields(locale, dict),
      createPath: '/master-data/partners',
      updatePath: (row) => `/master-data/partners/${row.id}`,
      detailHref,
      canCreate: canManage,
      canEdit: canManage,
    };
  }, [locale, dict, canManage]);

  return <ResourceCrudPage<PartnerRow> locale={locale} dict={dict} config={config} />;
}
