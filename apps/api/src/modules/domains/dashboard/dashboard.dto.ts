import { z } from 'zod';
import { isoDateSchema, uuidSchema } from '@erp/shared';

export const dashboardSummaryQuerySchema = z.object({
  asOf: isoDateSchema.optional(),
  branchId: uuidSchema.optional(),
});

export type DashboardSummaryQueryDto = z.infer<
  typeof dashboardSummaryQuerySchema
>;

/**
 * Notes on semantics:
 * - `asOf` bounds docDate (documents) and postingDate (journal lines) only;
 *   paidAmount and status are CURRENT values, not historical as of that date.
 * - receivables / payables / month-to-date figures are gross invoice/bill
 *   amounts in base currency; credit/debit notes are NOT netted.
 * - Branch scoping: BRANCH/OWN data-scope restrictions always apply; a branch
 *   equality filter is applied only when `branchId` is supplied.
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
  /** The bank/cash account's own currency. */
  currencyCode: string;
  /**
   * GL balance in company base currency (`balanceCurrency`). Null unless the
   * caller holds accounting:report:read. Bank accounts that share one GL
   * account each show the full GL balance (not split between them).
   */
  balance: string | null;
  balanceCurrency: string;
}

export interface DashboardTreasurySummary {
  pendingApprovalCount: number;
  accounts: DashboardTreasuryAccount[];
}

export interface DashboardInventorySummary {
  /** 0 when the caller lacks inventory:warehouse:read. */
  warehouseCount: number;
  /** Null unless the caller holds inventory:ledger:read. */
  itemsInStockCount: number | null;
  /** Ledger value (SUM of stock balance totalValue); null without inventory:ledger:read. */
  stockValue: string | null;
}

export interface DashboardRecentDocument {
  kind: 'SALES' | 'PURCHASE' | 'PAYMENT';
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
