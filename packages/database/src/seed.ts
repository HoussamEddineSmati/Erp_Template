import bcrypt from 'bcryptjs';
import { inArray } from 'drizzle-orm';
import type { Pool } from 'pg';
import { ALL_CORE_PERMISSIONS, hasPermission } from '@erp/shared/permissions';
import { createDb, createPool, type ErpDatabase, withTransaction } from './client';
import {
  accounts,
  bankCashAccounts,
  branches,
  companies,
  currencies,
  documentSequences,
  exchangeRates,
  fiscalPeriods,
  fiscalYears,
  itemCategories,
  items,
  partners,
  permissions,
  priceListItems,
  priceLists,
  rolePermissions,
  roles,
  taxRates,
  unitsOfMeasure,
  uomConversions,
  userRoles,
  users,
  warehouses,
  workflowDefinitions,
  workflowSteps,
} from './schema';

export function seedUuid(groupHex: string, seq: number): string {
  const prefix = groupHex.padStart(8, '0').slice(0, 8);
  const suffix = seq.toString(16).padStart(12, '0').slice(0, 12);
  return `${prefix}-0000-4000-8000-${suffix}`;
}

const MONTH_NAMES: ReadonlyArray<{ en: string; ar: string; days: number }> = [
  { en: 'January 2026', ar: 'يناير 2026', days: 31 },
  { en: 'February 2026', ar: 'فبراير 2026', days: 28 },
  { en: 'March 2026', ar: 'مارس 2026', days: 31 },
  { en: 'April 2026', ar: 'أبريل 2026', days: 30 },
  { en: 'May 2026', ar: 'مايو 2026', days: 31 },
  { en: 'June 2026', ar: 'يونيو 2026', days: 30 },
  { en: 'July 2026', ar: 'يوليو 2026', days: 31 },
  { en: 'August 2026', ar: 'أغسطس 2026', days: 31 },
  { en: 'September 2026', ar: 'سبتمبر 2026', days: 30 },
  { en: 'October 2026', ar: 'أكتوبر 2026', days: 31 },
  { en: 'November 2026', ar: 'نوفمبر 2026', days: 30 },
  { en: 'December 2026', ar: 'ديسمبر 2026', days: 31 },
];

// ---------------------------------------------------------------------------
// Sample-vertical permissions (60/40 extension demo).
// Remove together with `apps/api/src/modules/verticals/sample-vertical`.
// Codes are string literals on purpose: the database package must not import apps/api.
// They use their own deterministic UUID group so they can never collide with the core
// catalog IDs (group 10000008), no matter how many core permissions are added later.
// ---------------------------------------------------------------------------
const SAMPLE_VERTICAL_PERMISSIONS = [
  'verticals:job_order:read',
  'verticals:job_order:create',
  'verticals:job_order:complete',
  'verticals:job_order:reverse',
] as const;

const SEED_DOC_TYPES_V1 = [
  'SQ',
  'SO',
  'DN',
  'SINV',
  'SCN',
  'PO',
  'GRN',
  'BILL',
  'BDN',
  'PAY',
  'JE',
  'STKA',
  'STKT',
  'JOB',
] as const;
const SEED_DOC_TYPES_ADDED = ['STKR'] as const;

/** Every gapless document counter provisioned for each branch / fiscal year by the seed. */
export const SEED_DOC_TYPES: readonly string[] = [
  ...SEED_DOC_TYPES_V1,
  ...SEED_DOC_TYPES_ADDED,
];

/**
 * Permissions deliberately withheld from a role even though one of its wildcard patterns would
 * match. `accounting:journal:post_control` (manual journals on AR/AP/Inventory/GRNI control
 * accounts, R2 m1) is granted to ADMIN (via *:*:*) and FINANCE_MANAGER only.
 */
const ROLE_PERMISSION_EXCLUSIONS: Readonly<Record<string, readonly string[]>> = {
  ACCOUNTANT: ['accounting:journal:post_control'],
};

const CORE_PERMISSION_ID_GROUP = '10000008';
const SAMPLE_VERTICAL_PERMISSION_ID_GROUP = '10000024';

export interface PermissionSeedRow {
  id: string;
  code: string;
  module: string;
  resource: string;
  action: string;
  descriptionEn: string;
  descriptionAr: string;
}

function toPermissionRow(code: string, id: string): PermissionSeedRow {
  const [mod = 'core', res = 'resource', act = 'read'] = code.split(':');
  return {
    id,
    code,
    module: mod,
    resource: res,
    action: act,
    descriptionEn: `${mod} ${res} (${act})`,
    descriptionAr: `صلاحية ${mod} - ${res} (${act})`,
  };
}

/** Core permission catalog rows (deterministic IDs in group 10000008). */
export function buildCorePermissionRows(): PermissionSeedRow[] {
  return ALL_CORE_PERMISSIONS.map((code, idx) =>
    toPermissionRow(code, seedUuid(CORE_PERMISSION_ID_GROUP, idx + 1)),
  );
}

/** Sample-vertical permission rows (own ID group 10000024). */
export function buildSampleVerticalPermissionRows(): PermissionSeedRow[] {
  return SAMPLE_VERTICAL_PERMISSIONS.map((code, idx) =>
    toPermissionRow(code, seedUuid(SAMPLE_VERTICAL_PERMISSION_ID_GROUP, idx + 1)),
  );
}

/** Role -> permission wildcard patterns granted by the seed. */
export const ROLE_PERMISSION_PATTERNS: Readonly<Record<string, readonly string[]>> = {
  ADMIN: ['*:*:*'],
  FINANCE_MANAGER: [
    'org:*:read',
    'accounting:*:*',
    'treasury:*:*',
    'sales:invoice:*',
    'purchasing:order:read',
    'purchasing:order:approve',
    'purchasing:bill:*',
    'audit:log:read',
    'master_data:*:read',
    'printing:document:render',
  ],
  ACCOUNTANT: [
    'org:*:read',
    'accounting:*:*',
    'treasury:*:*',
    'sales:invoice:read',
    'sales:invoice:post',
    'sales:invoice:print',
    'purchasing:bill:read',
    'purchasing:bill:post',
    'master_data:*:read',
    'printing:document:render',
  ],
  INVENTORY_MANAGER: [
    'inventory:*:*',
    'master_data:*:*',
    'purchasing:receipt:*',
    'sales:delivery:*',
  ],
  SALES_USER: [
    'sales:*:*',
    'master_data:partner:*',
    'master_data:item:read',
    'master_data:uom:read',
    'master_data:price_list:read',
    'inventory:warehouse:read',
    'inventory:ledger:read',
    'printing:document:render',
  ],
  PURCHASING_USER: [
    'purchasing:*:*',
    'master_data:partner:*',
    'master_data:item:read',
    'master_data:uom:read',
    'inventory:warehouse:read',
    'inventory:ledger:read',
  ],
  BRANCH_CLERK: [
    'sales:quotation:read',
    'sales:quotation:create',
    'sales:order:read',
    'sales:order:create',
    'sales:invoice:read',
    'sales:invoice:create',
    'sales:invoice:print',
    'master_data:partner:read',
    'master_data:item:read',
    'inventory:ledger:read',
    'printing:document:render',
  ],
};

/** True when the seeded `role` is granted permission `code` (patterns minus explicit exclusions). */
export function roleGrantsPermission(role: string, code: string): boolean {
  if ((ROLE_PERMISSION_EXCLUSIONS[role] ?? []).includes(code)) {
    return false;
  }
  return hasPermission(ROLE_PERMISSION_PATTERNS[role] ?? [], code);
}

export async function seedDatabase(providedDb?: ErpDatabase): Promise<void> {
  // Allow zero-arg invocation (e.g. from E2E harness): own the pool when no db is injected.
  let ownedPool: Pool | null = null;
  try {
    let db = providedDb;
    if (!db) {
      ownedPool = createPool(resolveDatabaseUrl());
      db = createDb(ownedPool);
    }
    await runSeed(db);
  } finally {
    if (ownedPool) {
      await ownedPool.end();
    }
  }
}

function resolveDatabaseUrl(): string {
  return (
    process.env.DATABASE_URL ?? 'postgresql://erp:erp_dev_password@localhost:5432/erp_db'
  );
}

async function runSeed(db: ErpDatabase): Promise<void> {
  const passwordHash = bcrypt.hashSync('ErpAdmin@2026', 10);

  const companyId = seedUuid('10000001', 1);
  const branchRydId = seedUuid('10000002', 1);
  const branchJedId = seedUuid('10000002', 2);
  const fy2026Id = seedUuid('10000003', 1);

  await withTransaction(db, async (tx) => {
    // 1. Currencies
    await tx
      .insert(currencies)
      .values([
        {
          code: 'SAR',
          nameEn: 'Saudi Riyal',
          nameAr: 'ريال سعودي',
          symbol: 'ر.س',
          decimalPlaces: 2,
          isActive: true,
        },
        {
          code: 'USD',
          nameEn: 'US Dollar',
          nameAr: 'دولار أمريكي',
          symbol: '$',
          decimalPlaces: 2,
          isActive: true,
        },
        {
          code: 'EUR',
          nameEn: 'Euro',
          nameAr: 'يورو',
          symbol: '€',
          decimalPlaces: 2,
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 2. Demo Company & Branches
    await tx
      .insert(companies)
      .values({
        id: companyId,
        code: 'ALNOOR',
        nameEn: 'Al-Noor Trading Co.',
        nameAr: 'شركة النور للتجارة',
        taxNumber: '300000000000003',
        commercialRegNo: '1010000001',
        baseCurrencyCode: 'SAR',
        addressEn: 'King Fahd Road, Riyadh, Saudi Arabia',
        addressAr: 'طريق الملك فهد، الرياض، المملكة العربية السعودية',
        phone: '+966110000000',
        email: 'info@alnoor.erp.local',
        allowNegativeStock: false,
        settings: { defaultLocale: 'en', zatcaPhase: 1 },
        isActive: true,
      })
      .onConflictDoNothing();

    await tx
      .insert(branches)
      .values([
        {
          id: branchRydId,
          companyId,
          code: 'RYD',
          nameEn: 'Riyadh Head Office',
          nameAr: 'الفرع الرئيسي - الرياض',
          isHeadquarters: true,
          addressEn: 'Olaya District, Riyadh',
          addressAr: 'حي العليا، الرياض',
          phone: '+966110000001',
          isActive: true,
        },
        {
          id: branchJedId,
          companyId,
          code: 'JED',
          nameEn: 'Jeddah Branch',
          nameAr: 'فرع جدة',
          isHeadquarters: false,
          addressEn: 'Al-Rawdah District, Jeddah',
          addressAr: 'حي الروضة، جدة',
          phone: '+966120000002',
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 3. Exchange Rates
    await tx
      .insert(exchangeRates)
      .values([
        {
          id: seedUuid('10000004', 1),
          companyId,
          fromCurrency: 'USD',
          toCurrency: 'SAR',
          rate: '3.750000',
          effectiveDate: '2026-01-01',
        },
        {
          id: seedUuid('10000004', 2),
          companyId,
          fromCurrency: 'EUR',
          toCurrency: 'SAR',
          rate: '4.050000',
          effectiveDate: '2026-01-01',
        },
      ])
      .onConflictDoNothing();

    // 4. Fiscal Year & 12 Open Monthly Periods (FY2026)
    await tx
      .insert(fiscalYears)
      .values({
        id: fy2026Id,
        companyId,
        code: 'FY2026',
        nameEn: 'Fiscal Year 2026',
        nameAr: 'السنة المالية 2026',
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        isClosed: false,
      })
      .onConflictDoNothing();

    const periodRows = MONTH_NAMES.map((m, idx) => {
      const num = idx + 1;
      const mm = num.toString().padStart(2, '0');
      const dd = m.days.toString().padStart(2, '0');
      return {
        id: seedUuid('10000005', num),
        companyId,
        fiscalYearId: fy2026Id,
        periodNumber: num,
        code: `2026-${mm}`,
        nameEn: m.en,
        nameAr: m.ar,
        startDate: `2026-${mm}-01`,
        endDate: `2026-${mm}-${dd}`,
        status: 'OPEN' as const,
      };
    });
    await tx.insert(fiscalPeriods).values(periodRows).onConflictDoNothing();

    // 5. IFRS / SME Bilingual Chart of Accounts
    const accId = (seq: number) => seedUuid('10000006', seq);
    const coaRows = [
      // Assets (1000)
      { id: accId(1), code: '1000', nameEn: 'Assets', nameAr: 'الأصول', accountType: 'ASSET' as const, subType: null, parentId: null, isGroup: true, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(2), code: '1100', nameEn: 'Current Assets', nameAr: 'الأصول المتداولة', accountType: 'ASSET' as const, subType: null, parentId: accId(1), isGroup: true, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(3), code: '1110', nameEn: 'Cash & Banks', nameAr: 'النقدية والبنوك', accountType: 'ASSET' as const, subType: null, parentId: accId(2), isGroup: true, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(4), code: '1111', nameEn: 'Main Cash', nameAr: 'الصندوق الرئيسي', accountType: 'ASSET' as const, subType: 'CASH', parentId: accId(3), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(5), code: '1112', nameEn: 'Main Bank Account', nameAr: 'الحساب البنكي الرئيسي', accountType: 'ASSET' as const, subType: 'BANK', parentId: accId(3), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(6), code: '1120', nameEn: 'Accounts Receivable', nameAr: 'الذمم المدينة', accountType: 'ASSET' as const, subType: 'RECEIVABLE', parentId: accId(2), isGroup: false, requiresPartner: true, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(7), code: '1130', nameEn: 'Inventory', nameAr: 'المخزون', accountType: 'ASSET' as const, subType: 'INVENTORY', parentId: accId(2), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(8), code: '1140', nameEn: 'VAT Input (Recoverable)', nameAr: 'ضريبة القيمة المضافة - مدخلات', accountType: 'ASSET' as const, subType: 'VAT_INPUT', parentId: accId(2), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },

      // Liabilities (2000)
      { id: accId(9), code: '2000', nameEn: 'Liabilities', nameAr: 'الالتزامات', accountType: 'LIABILITY' as const, subType: null, parentId: null, isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(10), code: '2100', nameEn: 'Current Liabilities', nameAr: 'الالتزامات المتداولة', accountType: 'LIABILITY' as const, subType: null, parentId: accId(9), isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(11), code: '2110', nameEn: 'Accounts Payable', nameAr: 'الذمم الدائنة', accountType: 'LIABILITY' as const, subType: 'PAYABLE', parentId: accId(10), isGroup: false, requiresPartner: true, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(12), code: '2120', nameEn: 'Goods Received Not Invoiced', nameAr: 'بضائع مستلمة غير مفوترة', accountType: 'LIABILITY' as const, subType: 'GRNI', parentId: accId(10), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(13), code: '2130', nameEn: 'VAT Output (Payable)', nameAr: 'ضريبة القيمة المضافة - مخرجات', accountType: 'LIABILITY' as const, subType: 'VAT_OUTPUT', parentId: accId(10), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },

      // Equity (3000)
      { id: accId(14), code: '3000', nameEn: 'Equity', nameAr: 'حقوق الملكية', accountType: 'EQUITY' as const, subType: null, parentId: null, isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(15), code: '3100', nameEn: 'Capital & Retained Earnings', nameAr: 'رأس المال والأرباح المبقاة', accountType: 'EQUITY' as const, subType: null, parentId: accId(14), isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(16), code: '3110', nameEn: 'Share Capital', nameAr: 'رأس المال', accountType: 'EQUITY' as const, subType: null, parentId: accId(15), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: false },
      { id: accId(17), code: '3120', nameEn: 'Retained Earnings', nameAr: 'الأرباح المبقاة', accountType: 'EQUITY' as const, subType: null, parentId: accId(15), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },

      // Revenue (4000)
      { id: accId(18), code: '4000', nameEn: 'Revenue', nameAr: 'الإيرادات', accountType: 'REVENUE' as const, subType: null, parentId: null, isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(19), code: '4100', nameEn: 'Operating Revenue', nameAr: 'الإيرادات التشغيلية', accountType: 'REVENUE' as const, subType: null, parentId: accId(18), isGroup: true, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(20), code: '4110', nameEn: 'Sales Revenue', nameAr: 'إيرادات المبيعات', accountType: 'REVENUE' as const, subType: 'SALES_REVENUE', parentId: accId(19), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },
      { id: accId(21), code: '4120', nameEn: 'Sales Discounts', nameAr: 'خصومات المبيعات', accountType: 'REVENUE' as const, subType: 'SALES_DISCOUNT', parentId: accId(19), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: false },
      { id: accId(22), code: '4210', nameEn: 'Foreign Exchange Gain', nameAr: 'أرباح فروق العملة', accountType: 'REVENUE' as const, subType: 'FX_GAIN', parentId: accId(18), isGroup: false, requiresPartner: false, normalBalance: 'CREDIT' as const, isSystem: true },

      // Expenses (5000)
      { id: accId(23), code: '5000', nameEn: 'Expenses', nameAr: 'المصروفات', accountType: 'EXPENSE' as const, subType: null, parentId: null, isGroup: true, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(24), code: '5100', nameEn: 'Direct Costs & Expenses', nameAr: 'التكاليف والمصروفات المباشرة', accountType: 'EXPENSE' as const, subType: null, parentId: accId(23), isGroup: true, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(25), code: '5110', nameEn: 'Cost of Goods Sold', nameAr: 'تكلفة البضاعة المباعة', accountType: 'EXPENSE' as const, subType: 'COGS', parentId: accId(24), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(26), code: '5120', nameEn: 'Inventory Adjustment', nameAr: 'تسويات المخزون', accountType: 'EXPENSE' as const, subType: 'INVENTORY_ADJ', parentId: accId(24), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
      { id: accId(27), code: '5210', nameEn: 'General & Admin Expenses', nameAr: 'المصروفات الإدارية والعمومية', accountType: 'EXPENSE' as const, subType: null, parentId: accId(23), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: false },
      { id: accId(28), code: '5220', nameEn: 'FX Loss & Rounding', nameAr: 'خسائر وفروق تقريب العملة', accountType: 'EXPENSE' as const, subType: 'FX_LOSS', parentId: accId(23), isGroup: false, requiresPartner: false, normalBalance: 'DEBIT' as const, isSystem: true },
    ];

    for (const row of coaRows) {
      await tx
        .insert(accounts)
        .values({
          ...row,
          companyId,
          currencyCode: 'SAR',
          isActive: true,
        })
        .onConflictDoNothing();
    }

    // 6. Tax Rates (15% Standard VAT + 0% Zero-Rated VAT)
    const vat15Id = seedUuid('10000007', 1);
    const vat0Id = seedUuid('10000007', 2);
    await tx
      .insert(taxRates)
      .values([
        {
          id: vat15Id,
          companyId,
          code: 'VAT15',
          nameEn: 'Standard VAT 15%',
          nameAr: 'ضريبة القيمة المضافة 15%',
          rate: '15.000000',
          outputAccountId: accId(13), // 2130
          inputAccountId: accId(8), // 1140
          isDefault: true,
          isActive: true,
        },
        {
          id: vat0Id,
          companyId,
          code: 'VAT0',
          nameEn: 'Zero-Rated VAT 0%',
          nameAr: 'ضريبة القيمة المضافة 0%',
          rate: '0.000000',
          outputAccountId: accId(13),
          inputAccountId: accId(8),
          isDefault: false,
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 7. Permissions Catalog
    const corePermissionRows = buildCorePermissionRows();
    await tx.insert(permissions).values(corePermissionRows).onConflictDoNothing();

    // 7b. Sample-vertical permissions (remove together with modules/verticals/sample-vertical)
    const sampleVerticalPermissionRows = buildSampleVerticalPermissionRows();
    await tx.insert(permissions).values(sampleVerticalPermissionRows).onConflictDoNothing();

    // Re-read the persisted IDs: role mappings must reference what is actually in the DB,
    // not the in-memory IDs (onConflictDoNothing would silently keep pre-existing rows).
    const seededPermissionCodes = [
      ...corePermissionRows,
      ...sampleVerticalPermissionRows,
    ].map((row) => row.code);
    const persistedPermissions = await tx
      .select({ id: permissions.id, code: permissions.code })
      .from(permissions)
      .where(inArray(permissions.code, seededPermissionCodes));
    const missingPermissionCodes = seededPermissionCodes.filter(
      (code) => !persistedPermissions.some((p) => p.code === code),
    );
    if (missingPermissionCodes.length > 0) {
      throw new Error(
        `Seed: permissions missing after insert: ${missingPermissionCodes.join(', ')}`,
      );
    }

    // 8. Roles (with DataScope)
    const roleIds = {
      ADMIN: seedUuid('10000009', 1),
      FINANCE_MANAGER: seedUuid('10000009', 2),
      ACCOUNTANT: seedUuid('10000009', 3),
      INVENTORY_MANAGER: seedUuid('10000009', 4),
      SALES_USER: seedUuid('10000009', 5),
      PURCHASING_USER: seedUuid('10000009', 6),
      BRANCH_CLERK: seedUuid('10000009', 7),
    } as const;

    await tx
      .insert(roles)
      .values([
        { id: roleIds.ADMIN, companyId, code: 'ADMIN', nameEn: 'System Administrator', nameAr: 'مدير النظام', dataScope: 'ALL', isSystem: true },
        { id: roleIds.FINANCE_MANAGER, companyId, code: 'FINANCE_MANAGER', nameEn: 'Finance Manager', nameAr: 'المدير المالي', dataScope: 'COMPANY', isSystem: true },
        { id: roleIds.ACCOUNTANT, companyId, code: 'ACCOUNTANT', nameEn: 'Accountant', nameAr: 'محاسب', dataScope: 'COMPANY', isSystem: true },
        { id: roleIds.INVENTORY_MANAGER, companyId, code: 'INVENTORY_MANAGER', nameEn: 'Inventory Manager', nameAr: 'مدير المخزون', dataScope: 'BRANCH', isSystem: true },
        { id: roleIds.SALES_USER, companyId, code: 'SALES_USER', nameEn: 'Sales Executive', nameAr: 'موظف مبيعات', dataScope: 'BRANCH', isSystem: true },
        { id: roleIds.PURCHASING_USER, companyId, code: 'PURCHASING_USER', nameEn: 'Purchasing Officer', nameAr: 'موظف مشتريات', dataScope: 'BRANCH', isSystem: true },
        { id: roleIds.BRANCH_CLERK, companyId, code: 'BRANCH_CLERK', nameEn: 'Branch Clerk', nameAr: 'موظف فرع', dataScope: 'OWN', isSystem: true },
      ])
      .onConflictDoNothing();

    // Role -> Permission mappings: see ROLE_PERMISSION_PATTERNS / ROLE_PERMISSION_EXCLUSIONS
    const rpRows: Array<{ roleId: string; permissionId: string }> = [];
    for (const roleKey of Object.keys(roleIds) as Array<keyof typeof roleIds>) {
      for (const perm of persistedPermissions) {
        if (roleGrantsPermission(roleKey, perm.code)) {
          rpRows.push({
            roleId: roleIds[roleKey],
            permissionId: perm.id,
          });
        }
      }
    }
    if (rpRows.length > 0) {
      await tx.insert(rolePermissions).values(rpRows).onConflictDoNothing();
    }

    // 9. Demo Users & User-Role Assignments
    const adminUserId = seedUuid('10000010', 1);
    const financeUserId = seedUuid('10000010', 2);
    const jeddahUserId = seedUuid('10000010', 3);

    await tx
      .insert(users)
      .values([
        {
          id: adminUserId,
          companyId,
          defaultBranchId: branchRydId,
          email: 'admin@erp.local',
          passwordHash,
          fullNameEn: 'System Administrator',
          fullNameAr: 'مدير النظام',
          preferredLocale: 'en',
          isActive: true,
        },
        {
          id: financeUserId,
          companyId,
          defaultBranchId: branchRydId,
          email: 'finance@erp.local',
          passwordHash,
          fullNameEn: 'Fatima Al-Mansour',
          fullNameAr: 'فاطمة المنصور',
          preferredLocale: 'ar',
          isActive: true,
        },
        {
          id: jeddahUserId,
          companyId,
          defaultBranchId: branchJedId,
          email: 'jeddah@erp.local',
          passwordHash,
          fullNameEn: 'Khalid Al-Harbi',
          fullNameAr: 'خالد الحربي',
          preferredLocale: 'ar',
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(userRoles)
      .values([
        { id: seedUuid('10000011', 1), userId: adminUserId, roleId: roleIds.ADMIN, companyId, branchId: null },
        { id: seedUuid('10000011', 2), userId: financeUserId, roleId: roleIds.FINANCE_MANAGER, companyId, branchId: null },
        { id: seedUuid('10000011', 3), userId: jeddahUserId, roleId: roleIds.BRANCH_CLERK, companyId, branchId: branchJedId },
        { id: seedUuid('10000011', 4), userId: jeddahUserId, roleId: roleIds.SALES_USER, companyId, branchId: branchJedId },
      ])
      .onConflictDoNothing();

    // 10. Warehouses
    const whRydId = seedUuid('10000012', 1);
    const whJedId = seedUuid('10000012', 2);
    await tx
      .insert(warehouses)
      .values([
        {
          id: whRydId,
          companyId,
          branchId: branchRydId,
          code: 'WH-RYD',
          nameEn: 'Riyadh Main Warehouse',
          nameAr: 'مستودع الرياض الرئيسي',
          isDefault: true,
          isActive: true,
        },
        {
          id: whJedId,
          companyId,
          branchId: branchJedId,
          code: 'WH-JED',
          nameEn: 'Jeddah Branch Warehouse',
          nameAr: 'مستودع فرع جدة',
          isDefault: true,
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 11. Units of Measure & Conversions
    const uomPcsId = seedUuid('10000013', 1);
    const uomBoxId = seedUuid('10000013', 2);
    const uomKgId = seedUuid('10000013', 3);
    const uomHrId = seedUuid('10000013', 4);

    await tx
      .insert(unitsOfMeasure)
      .values([
        { id: uomPcsId, companyId, code: 'PCS', nameEn: 'Piece', nameAr: 'قطعة', isBase: true, isActive: true },
        { id: uomBoxId, companyId, code: 'BOX', nameEn: 'Box (12 Pcs)', nameAr: 'صندوق (12 قطعة)', isBase: false, isActive: true },
        { id: uomKgId, companyId, code: 'KG', nameEn: 'Kilogram', nameAr: 'كيلوجرام', isBase: true, isActive: true },
        { id: uomHrId, companyId, code: 'HR', nameEn: 'Hour', nameAr: 'ساعة', isBase: true, isActive: true },
      ])
      .onConflictDoNothing();

    await tx
      .insert(uomConversions)
      .values({
        id: seedUuid('10000014', 1),
        companyId,
        fromUomId: uomBoxId,
        toUomId: uomPcsId,
        conversionFactor: '12.000000',
        isActive: true,
      })
      .onConflictDoNothing();

    // 12. Item Categories & Sample Items
    const catGenId = seedUuid('10000015', 1);
    const catSvcId = seedUuid('10000015', 2);
    await tx
      .insert(itemCategories)
      .values([
        {
          id: catGenId,
          companyId,
          parentId: null,
          code: 'CAT-GEN',
          nameEn: 'General Goods',
          nameAr: 'بضائع عامة',
          inventoryAccountId: accId(7), // 1130
          cogsAccountId: accId(25), // 5110
          revenueAccountId: accId(20), // 4110
          isActive: true,
        },
        {
          id: catSvcId,
          companyId,
          parentId: null,
          code: 'CAT-SVC',
          nameEn: 'Services',
          nameAr: 'خدمات',
          inventoryAccountId: null,
          cogsAccountId: null,
          revenueAccountId: accId(20), // 4110
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    const item1Id = seedUuid('10000016', 1);
    const item2Id = seedUuid('10000016', 2);
    const item3Id = seedUuid('10000016', 3);

    await tx
      .insert(items)
      .values([
        {
          id: item1Id,
          companyId,
          sku: 'ITEM-001',
          barcode: '6281000000011',
          nameEn: 'Laptop Pro 15',
          nameAr: 'حاسب محمول برو 15',
          descriptionEn: 'Enterprise 15-inch workstation laptop',
          descriptionAr: 'جهاز حاسب محمول للأعمال مقاس 15 بوصة',
          categoryId: catGenId,
          baseUomId: uomPcsId,
          itemType: 'STOCK',
          standardCost: '2500.0000',
          salePrice: '3500.0000',
          defaultTaxId: vat15Id,
          allowNegativeStock: false,
          customData: {},
          isActive: true,
        },
        {
          id: item2Id,
          companyId,
          sku: 'ITEM-002',
          barcode: '6281000000028',
          nameEn: 'A4 Paper Box',
          nameAr: 'صندوق ورق A4',
          descriptionEn: '5-ream carton of A4 80gsm copy paper',
          descriptionAr: 'كرتون ورق طباعة A4 80 جم',
          categoryId: catGenId,
          baseUomId: uomBoxId,
          itemType: 'STOCK',
          standardCost: '120.0000',
          salePrice: '180.0000',
          defaultTaxId: vat15Id,
          allowNegativeStock: false,
          customData: {},
          isActive: true,
        },
        {
          id: item3Id,
          companyId,
          sku: 'ITEM-003',
          barcode: null,
          nameEn: 'ERP Consulting Hour',
          nameAr: 'ساعة استشارات أنظمة',
          descriptionEn: 'Technical implementation and training advisory hour',
          descriptionAr: 'ساعة استشارات تقنية وتدريب على النظام',
          categoryId: catSvcId,
          baseUomId: uomHrId,
          itemType: 'SERVICE',
          standardCost: '0.0000',
          salePrice: '400.0000',
          defaultTaxId: vat15Id,
          allowNegativeStock: false,
          customData: {},
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 13. Partners (Customer / Supplier / Both)
    await tx
      .insert(partners)
      .values([
        {
          id: seedUuid('10000017', 1),
          companyId,
          branchId: branchRydId,
          code: 'CUST-001',
          partnerType: 'CUSTOMER',
          nameEn: 'Horizon Retail LLC',
          nameAr: 'شركة الأفق للتجزئة ذ.م.م',
          taxNumber: '310000000000003',
          email: 'ap@horizon.example.local',
          phone: '+966500000001',
          addressEn: 'Al-Malaz, Riyadh',
          addressAr: 'حي الملز، الرياض',
          arAccountId: accId(6), // 1120
          apAccountId: null,
          creditLimit: '100000.0000',
          paymentTermsDays: 30,
          customData: {},
          isActive: true,
        },
        {
          id: seedUuid('10000017', 2),
          companyId,
          branchId: branchRydId,
          code: 'SUPP-001',
          partnerType: 'SUPPLIER',
          nameEn: 'Gulf Tech Supplies',
          nameAr: 'مؤسسة تقنية الخليج للتوريدات',
          taxNumber: '320000000000003',
          email: 'sales@gulftech.example.local',
          phone: '+966500000002',
          addressEn: 'Al-Khobar Industrial Area',
          addressAr: 'المنطقة الصناعية، الخبر',
          arAccountId: null,
          apAccountId: accId(11), // 2110
          creditLimit: '0.0000',
          paymentTermsDays: 45,
          customData: {},
          isActive: true,
        },
        {
          id: seedUuid('10000017', 3),
          companyId,
          branchId: branchJedId,
          code: 'PART-001',
          partnerType: 'BOTH',
          nameEn: 'United Logistics Co.',
          nameAr: 'الشركة المتحدة للخدمات اللوجستية',
          taxNumber: '330000000000003',
          email: 'billing@unitedlog.example.local',
          phone: '+966500000003',
          addressEn: 'Jeddah Islamic Port Road',
          addressAr: 'طريق ميناء جدة الإسلامي',
          arAccountId: accId(6),
          apAccountId: accId(11),
          creditLimit: '50000.0000',
          paymentTermsDays: 30,
          customData: {},
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 14. Standard Sales Price List
    const priceListId = seedUuid('10000018', 1);
    await tx
      .insert(priceLists)
      .values({
        id: priceListId,
        companyId,
        code: 'PL-STD-SAR',
        nameEn: 'Standard Sales Price List (SAR)',
        nameAr: 'قائمة أسعار المبيعات القياسية (ريال)',
        currencyCode: 'SAR',
        priceListType: 'SALES',
        isDefault: true,
        isActive: true,
      })
      .onConflictDoNothing();

    await tx
      .insert(priceListItems)
      .values([
        {
          id: seedUuid('10000019', 1),
          priceListId,
          itemId: item1Id,
          uomId: uomPcsId,
          minQty: '1.000000',
          unitPrice: '3500.0000',
          validFrom: '2026-01-01',
          validTo: null,
        },
        {
          id: seedUuid('10000019', 2),
          priceListId,
          itemId: item2Id,
          uomId: uomBoxId,
          minQty: '1.000000',
          unitPrice: '180.0000',
          validFrom: '2026-01-01',
          validTo: null,
        },
        {
          id: seedUuid('10000019', 3),
          priceListId,
          itemId: item3Id,
          uomId: uomHrId,
          minQty: '1.000000',
          unitPrice: '400.0000',
          validFrom: '2026-01-01',
          validTo: null,
        },
      ])
      .onConflictDoNothing();

    // 15. Bank & Cash Accounts
    await tx
      .insert(bankCashAccounts)
      .values([
        {
          id: seedUuid('10000020', 1),
          companyId,
          branchId: branchRydId,
          code: 'CASH-RYD',
          nameEn: 'Riyadh Cash Box',
          nameAr: 'صندوق الرياض النقدي',
          accountType: 'CASH',
          glAccountId: accId(4), // 1111
          currencyCode: 'SAR',
          bankName: null,
          iban: null,
          isActive: true,
        },
        {
          id: seedUuid('10000020', 2),
          companyId,
          branchId: branchRydId,
          code: 'BANK-RYD',
          nameEn: 'Al-Noor Main Bank (SAR)',
          nameAr: 'الحساب البنكي الرئيسي - النور',
          accountType: 'BANK',
          glAccountId: accId(5), // 1112
          currencyCode: 'SAR',
          bankName: 'National Commercial Bank',
          iban: 'SA0380000000608010167519',
          isActive: true,
        },
        {
          id: seedUuid('10000020', 3),
          companyId,
          branchId: branchJedId,
          code: 'CASH-JED',
          nameEn: 'Jeddah Cash Box',
          nameAr: 'صندوق جدة النقدي',
          accountType: 'CASH',
          glAccountId: accId(4), // 1111
          currencyCode: 'SAR',
          bankName: null,
          iban: null,
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    // 16. Document Sequences for Both RYD & JED (FY2026)
    // The first 14 doc types keep their historical deterministic IDs (group 10000021, sequential);
    // doc types added later (STKR = dedicated stock-reversal series, R2 M1) use a separate ID
    // range so existing IDs never shift. Mirror of STANDARD_DOC_TYPES in the API's sequences service
    // (asserted equal by apps/api spec).
    const seqRows: Array<typeof documentSequences.$inferInsert> = [];
    let seqCounter = 1;
    for (const branchId of [branchRydId, branchJedId]) {
      for (const docType of SEED_DOC_TYPES_V1) {
        seqRows.push({
          id: seedUuid('10000021', seqCounter++),
          companyId,
          branchId,
          docType,
          fiscalYear: 2026,
          prefix: docType,
          nextNumber: 1,
          padding: 5,
        });
      }
    }
    let extraSeqCounter = 1000;
    for (const branchId of [branchRydId, branchJedId]) {
      for (const docType of SEED_DOC_TYPES_ADDED) {
        seqRows.push({
          id: seedUuid('10000021', extraSeqCounter++),
          companyId,
          branchId,
          docType,
          fiscalYear: 2026,
          prefix: docType,
          nextNumber: 1,
          padding: 5,
        });
      }
    }
    await tx.insert(documentSequences).values(seqRows).onConflictDoNothing();

    // 17. Approval Workflow Definitions & Steps
    const wfSalesInvId = seedUuid('10000022', 1);
    const wfPoId = seedUuid('10000022', 2);
    const wfPayId = seedUuid('10000022', 3);

    await tx
      .insert(workflowDefinitions)
      .values([
        {
          id: wfSalesInvId,
          companyId,
          docType: 'SALES_INVOICE',
          nameEn: 'High-Value Sales Invoice Approval',
          nameAr: 'اعتماد فواتير المبيعات عالية القيمة',
          minAmount: '10000.0000',
          isActive: true,
        },
        {
          id: wfPoId,
          companyId,
          docType: 'PURCHASE_ORDER',
          nameEn: 'Purchase Order Approval',
          nameAr: 'اعتماد أوامر الشراء',
          minAmount: '5000.0000',
          isActive: true,
        },
        {
          id: wfPayId,
          companyId,
          docType: 'PAYMENT_ENTRY',
          nameEn: 'High-Value Payment Approval',
          nameAr: 'اعتماد سندات الدفع عالية القيمة',
          minAmount: '10000.0000',
          isActive: true,
        },
      ])
      .onConflictDoNothing();

    await tx
      .insert(workflowSteps)
      .values([
        {
          id: seedUuid('10000023', 1),
          workflowDefinitionId: wfSalesInvId,
          stepOrder: 1,
          roleId: roleIds.FINANCE_MANAGER,
          actionLabelEn: 'Finance Manager Approval',
          actionLabelAr: 'اعتماد المدير المالي',
          requireComment: false,
        },
        {
          id: seedUuid('10000023', 2),
          workflowDefinitionId: wfPoId,
          stepOrder: 1,
          roleId: roleIds.FINANCE_MANAGER,
          actionLabelEn: 'Finance Manager Approval',
          actionLabelAr: 'اعتماد المدير المالي',
          requireComment: false,
        },
        {
          id: seedUuid('10000023', 3),
          workflowDefinitionId: wfPayId,
          stepOrder: 1,
          roleId: roleIds.FINANCE_MANAGER,
          actionLabelEn: 'Finance Manager Approval',
          actionLabelAr: 'اعتماد المدير المالي',
          requireComment: true,
        },
      ])
      .onConflictDoNothing();
  });
}

async function main(): Promise<void> {
  const databaseUrl = resolveDatabaseUrl();
  const pool = createPool(databaseUrl);
  const db = createDb(pool);

  try {
    await seedDatabase(db);
    console.log('Seed completed successfully (ALNOOR / RYD + JED / FY2026).');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}
