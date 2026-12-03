/**
 * Contract (v2) for GET /api/v1/dashboard/summary?asOf=&branchId= (money values are 4dp
 * strings). Omitting branchId means company-wide within the user's data scope.
 */
export interface DashboardSalesSummary {
  draftCount: number;
  pendingApprovalCount: number;
  openInvoiceCount: number;
  receivablesOutstanding: string;
  postedMonthToDate: string;
}

export interface DashboardPurchasingSummary {
  draftCount: number;
  pendingApprovalCount: number;
  openBillCount: number;
  payablesOutstanding: string;
  postedMonthToDate: string;
}

export interface DashboardTreasuryAccount {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  /** The account's own currency (badge only). */
  currencyCode: string;
  /** Balance in the base currency; null when the user lacks access. */
  balance: string | null;
  /** Currency of `balance` (base currency) - format with this, not `currencyCode`. */
  balanceCurrency: string;
}

export interface DashboardTreasurySummary {
  pendingApprovalCount: number;
  accounts: DashboardTreasuryAccount[];
}

export interface DashboardInventorySummary {
  warehouseCount: number;
  itemsInStockCount: number | null;
  stockValue: string | null;
}

export type DashboardRecentDocumentKind = 'SALES' | 'PURCHASE' | 'PAYMENT';

export interface DashboardRecentDocument {
  kind: DashboardRecentDocumentKind;
  id: string;
  docType: string;
  docNumber: string | null;
  status: string;
  docDate: string;
  partnerNameEn: string | null;
  partnerNameAr: string | null;
  grandTotal: string;
  currencyCode: string;
}

export interface DashboardSummary {
  asOf: string;
  companyId: string;
  branchId: string | null;
  baseCurrency: string;
  sales: DashboardSalesSummary | null;
  purchasing: DashboardPurchasingSummary | null;
  treasury: DashboardTreasurySummary | null;
  inventory: DashboardInventorySummary | null;
  recentDocuments: DashboardRecentDocument[];
}

const SALES_SLUGS: Record<string, string> = {
  QUOTATION: 'quotations',
  ORDER: 'orders',
  DELIVERY: 'deliveries',
  INVOICE: 'invoices',
  CREDIT_NOTE: 'credit-notes',
};

const PURCHASE_SLUGS: Record<string, string> = {
  ORDER: 'orders',
  RECEIPT: 'receipts',
  BILL: 'bills',
  DEBIT_NOTE: 'debit-notes',
};

/** Returns the href for a recent-document row, or null when no detail route exists. */
export function recentDocumentHref(
  locale: string,
  doc: Pick<DashboardRecentDocument, 'kind' | 'docType' | 'id'>,
): string | null {
  if (doc.kind === 'PAYMENT') {
    return `/${locale}/treasury/payments/${doc.id}`;
  }
  const map = doc.kind === 'SALES' ? SALES_SLUGS : PURCHASE_SLUGS;
  const slug = map[doc.docType];
  if (!slug) {
    return null;
  }
  return `/${locale}/${doc.kind === 'SALES' ? 'sales' : 'purchasing'}/${slug}/${doc.id}`;
}
