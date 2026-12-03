import type { ErpNavGroup } from '@/components/erp/ErpShell';
import { PURCHASING_DOC_TYPES, SALES_DOC_TYPES } from './documents';
import type { ErpDictionary, Locale } from './i18n';

/**
 * Full ERP navigation (all feature routes, including treasury / accounting /
 * platform). Items carry a permission code; ErpShell filters them per user.
 */
export function buildNavGroups(locale: Locale, dict: ErpDictionary): ErpNavGroup[] {
  const base = `/${locale}`;
  const nav = dict.nav;

  return [
    {
      id: 'home',
      label: nav.dashboard,
      items: [{ id: 'dashboard', label: nav.dashboard, href: `${base}/dashboard` }],
    },
    {
      id: 'org',
      label: nav.org,
      items: [
        {
          id: 'org-companies',
          label: nav.companiesOnly,
          href: `${base}/org/companies`,
          permission: 'org:company:read',
        },
        {
          id: 'org-branches',
          label: nav.branches,
          href: `${base}/org/branches`,
          permission: 'org:branch:read',
        },
        {
          id: 'org-fiscal-years',
          label: nav.fiscalYears,
          href: `${base}/org/fiscal-years`,
          permission: 'org:fiscal:read',
        },
      ],
    },
    {
      id: 'master-data',
      label: nav.masterData,
      items: [
        {
          id: 'md-partners',
          label: nav.partners,
          href: `${base}/master-data/partners`,
          permission: 'master_data:partner:read',
        },
        {
          id: 'md-items',
          label: nav.items,
          href: `${base}/master-data/items`,
          permission: 'master_data:item:read',
        },
        {
          id: 'md-categories',
          label: nav.categories,
          href: `${base}/master-data/categories`,
          permission: 'master_data:item:read',
        },
        {
          id: 'md-uoms',
          label: nav.uoms,
          href: `${base}/master-data/uoms`,
          permission: 'master_data:uom:read',
        },
        {
          id: 'md-price-lists',
          label: nav.priceLists,
          href: `${base}/master-data/price-lists`,
          permission: 'master_data:price_list:read',
        },
      ],
    },
    {
      id: 'inventory',
      label: nav.inventory,
      items: [
        {
          id: 'inv-warehouses',
          label: nav.warehouses,
          href: `${base}/inventory/warehouses`,
          permission: 'inventory:warehouse:read',
        },
        {
          id: 'inv-balances',
          label: nav.stockBalances,
          href: `${base}/inventory/balances`,
          permission: 'inventory:ledger:read',
        },
        {
          id: 'inv-ledger',
          label: nav.stockLedger,
          href: `${base}/inventory/ledger`,
          permission: 'inventory:ledger:read',
        },
        {
          id: 'inv-adjustments',
          label: nav.stockAdjustments,
          href: `${base}/inventory/adjustments`,
          permission: 'inventory:ledger:adjust',
        },
      ],
    },
    {
      id: 'sales',
      label: nav.sales,
      items: SALES_DOC_TYPES.map((entry) => ({
        id: `sales-${entry.slug}`,
        label: nav[entry.navKey],
        href: `${base}/sales/${entry.slug}`,
        permission: entry.readPermission,
      })),
    },
    {
      id: 'purchasing',
      label: nav.purchasing,
      items: PURCHASING_DOC_TYPES.map((entry) => ({
        id: `purchasing-${entry.slug}`,
        label: nav[entry.navKey],
        href: `${base}/purchasing/${entry.slug}`,
        permission: entry.readPermission,
      })),
    },
    {
      id: 'treasury',
      label: nav.treasury,
      items: [
        {
          id: 'treasury-accounts',
          label: nav.bankCashAccounts,
          href: `${base}/treasury/accounts`,
          permission: 'treasury:account:read',
        },
        {
          id: 'treasury-payments',
          label: nav.payments,
          href: `${base}/treasury/payments`,
          permission: 'treasury:payment:read',
        },
      ],
    },
    {
      id: 'accounting',
      label: nav.accounting,
      items: [
        {
          id: 'acc-accounts',
          label: nav.chartOfAccounts,
          href: `${base}/accounting/accounts`,
          permission: 'accounting:coa:read',
        },
        {
          id: 'acc-journals',
          label: nav.journalEntries,
          href: `${base}/accounting/journal-entries`,
          permission: 'accounting:journal:read',
        },
        {
          id: 'acc-trial-balance',
          label: nav.trialBalance,
          href: `${base}/accounting/trial-balance`,
          permission: 'accounting:report:read',
        },
        {
          id: 'acc-general-ledger',
          label: nav.generalLedger,
          href: `${base}/accounting/general-ledger`,
          permission: 'accounting:report:read',
        },
      ],
    },
    {
      id: 'platform',
      label: nav.platform,
      items: [
        {
          id: 'platform-users',
          label: nav.users,
          href: `${base}/platform/users`,
          permission: 'iam:user:read',
        },
        {
          id: 'platform-roles',
          label: nav.roles,
          href: `${base}/platform/roles`,
          permission: 'iam:role:read',
        },
        {
          id: 'platform-workflows',
          label: nav.workflows,
          href: `${base}/platform/workflows`,
          permission: 'workflow:definition:read',
        },
        {
          id: 'platform-audit',
          label: nav.auditLogs,
          href: `${base}/platform/audit`,
          permission: 'audit:log:read',
        },
        {
          id: 'platform-custom-fields',
          label: nav.customFieldDefs,
          href: `${base}/platform/custom-fields`,
          permission: 'custom_fields:definition:read',
        },
        {
          id: 'platform-sequences',
          label: nav.sequences,
          href: `${base}/platform/sequences`,
          permission: 'sequences:sequence:read',
        },
      ],
    },
  ];
}
