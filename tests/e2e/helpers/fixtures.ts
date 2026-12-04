let counter = 0;

export function runTag(prefix = 'E2E'): string {
  counter += 1;
  const ts = Date.now().toString(36).toUpperCase();
  const seq = String(counter).padStart(3, '0');
  return `${prefix}-${ts}-${seq}`;
}

export const FIXTURE_COMPANY = {
  code: 'ALNOOR',
  nameEn: 'Al-Noor Trading Co.',
  nameAr: 'شركة النور للتجارة',
  vatNumber: '300000000000003',
  baseCurrency: 'SAR',
  countryCode: 'SA',
} as const;

export const FIXTURE_BRANCHES = {
  hq: {
    code: 'RYD',
    nameEn: 'Riyadh Head Office',
    nameAr: 'الفرع الرئيسي - الرياض',
  },
  jeddah: {
    code: 'JED',
    nameEn: 'Jeddah Regional Branch',
    nameAr: 'فرع جدة الإقليمي',
  },
} as const;

export const FIXTURE_PARTNERS = {
  customer: {
    code: 'CUST-001',
    partnerType: 'CUSTOMER',
    nameEn: 'Horizon Retail LLC',
    nameAr: 'شركة الأفق للتجزئة',
    vatNumber: '310000000000003',
    creditLimit: '50000.0000',
  },
  supplier: {
    code: 'SUPP-001',
    partnerType: 'SUPPLIER',
    nameEn: 'Gulf Hardware Supply',
    nameAr: 'توريدات الخليج للأجهزة',
    vatNumber: '320000000000003',
    creditLimit: '0.0000',
  },
  both: {
    code: 'PART-BOTH-001',
    partnerType: 'BOTH',
    nameEn: 'Arabia Integrated Logistics',
    nameAr: 'العربية للخدمات اللوجستية المتكاملة',
    vatNumber: '330000000000003',
    creditLimit: '25000.0000',
  },
} as const;

export const FIXTURE_ITEMS = {
  stockLaptop: {
    sku: 'SKU-LAP-001',
    itemType: 'STOCK',
    nameEn: 'Enterprise Workstation Laptop',
    nameAr: 'حاسب محمول للأعمال',
    uomCode: 'PCS',
    altUomCode: 'BOX',
    altConversionFactor: '12.000000',
    standardCost: '2500.0000',
    salePrice: '3200.0000',
    vatRate: '15.000000',
  },
  serviceInstall: {
    sku: 'SRV-INST-001',
    itemType: 'SERVICE',
    nameEn: 'On-Site Deployment Service',
    nameAr: 'خدمة التركيب والتشغيل بالموقع',
    uomCode: 'SRV',
    standardCost: '0.0000',
    salePrice: '750.0000',
    vatRate: '15.000000',
  },
} as const;

export const FIXTURE_MONEY_CASES = {
  ieee754Classic: {
    a: '0.1',
    b: '0.2',
    expectedSum: '0.3000',
  },
  discountedVatLine: {
    qty: '3.000000',
    unitPrice: '100.0000',
    discountAmount: '50.0000',
    taxRate: '15.000000',
    expectedSubtotal: '300.0000',
    expectedTaxable: '250.0000',
    expectedTax: '37.5000',
    expectedTotal: '287.5000',
  },
  fxUsdToSar: {
    amount: '100.0000',
    exchangeRate: '3.750000',
    expectedBaseAmount: '375.0000',
  },
  mwaTwoReceipts: {
    initialQty: '10.000000',
    initialTotalValue: '1000.0000',
    receiptQty: '10.000000',
    receiptUnitCost: '120.0000',
    expectedNewQty: '20.000000',
    expectedNewValue: '2200.0000',
    expectedAvgCost: '110.0000',
  },
} as const;

export const FIXTURE_QR_CASES = {
  asciiInvoice: {
    sellerName: 'Al-Noor Trading Co.',
    vatNumber: '300000000000003',
    timestamp: '2026-11-29T10:30:00Z',
    invoiceTotal: '1150.00',
    vatTotal: '150.00',
  },
  arabicInvoice: {
    sellerName: 'شركة النور للتجارة المحدودة',
    vatNumber: '300000000000003',
    timestamp: '2026-11-29T10:30:00Z',
    invoiceTotal: '2300.00',
    vatTotal: '300.00',
  },
} as const;

export const FIXTURE_JOURNAL_TEMPLATES = {
  balancedTwoLine: [
    { accountCode: '1110', baseDebit: '1150.0000', baseCredit: '0.0000' },
    { accountCode: '4100', baseDebit: '0.0000', baseCredit: '1000.0000' },
    { accountCode: '2130', baseDebit: '0.0000', baseCredit: '150.0000' },
  ],
  unbalancedBySmallestUnit: [
    { accountCode: '1110', baseDebit: '100.0001', baseCredit: '0.0000' },
    { accountCode: '4100', baseDebit: '0.0000', baseCredit: '100.0000' },
  ],
} as const;

export const SEEDED_ADMIN_CREDENTIALS = {
  email: process.env.E2E_ADMIN_EMAIL ?? 'admin@erp.local',
  password: process.env.E2E_ADMIN_PASSWORD ?? 'ErpAdmin@2026',
} as const;

/**
 * Seeded users whose sessions global-setup shares with workers for incidental setup logins
 * (`ErpApiClient.loginCached`). All seeded users share the seeded admin password.
 */
export const SEEDED_SESSION_USERS = [
  { email: SEEDED_ADMIN_CREDENTIALS.email, password: SEEDED_ADMIN_CREDENTIALS.password },
  { email: 'finance@erp.local', password: SEEDED_ADMIN_CREDENTIALS.password },
  { email: 'jeddah@erp.local', password: SEEDED_ADMIN_CREDENTIALS.password },
] as const;
