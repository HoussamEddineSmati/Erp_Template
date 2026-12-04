import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  accounts,
  and,
  bankCashAccounts,
  companies,
  desc,
  eq,
  inArray,
  journalEntries,
  journalEntryLines,
  lte,
  partners,
  paymentEntries,
  purchaseDocuments,
  salesDocuments,
  sql,
  stockBalances,
  warehouses,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  type ErpDecimal,
  hasPermission,
  roundMoney,
  toDecimal,
} from '@erp/shared';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import type { RequestContextData } from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import type {
  DashboardInventorySummary,
  DashboardPurchasingSummary,
  DashboardRecentDocument,
  DashboardSalesSummary,
  DashboardSummary,
  DashboardSummaryQueryDto,
  DashboardTreasuryAccount,
  DashboardTreasurySummary,
} from './dashboard.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;
type ColumnRef = Parameters<typeof eq>[0];
type SalesDocType = (typeof salesDocuments.docType.enumValues)[number];
type PurchaseDocType = (typeof purchaseDocuments.docType.enumValues)[number];

const RECENT_LIMIT = 10;

const SALES_DOC_READ: Record<SalesDocType, string> = {
  QUOTATION: CORE_PERMISSIONS.sales.quotationRead,
  ORDER: CORE_PERMISSIONS.sales.orderRead,
  DELIVERY: CORE_PERMISSIONS.sales.deliveryRead,
  INVOICE: CORE_PERMISSIONS.sales.invoiceRead,
  CREDIT_NOTE: CORE_PERMISSIONS.sales.invoiceRead,
};

const PURCHASE_DOC_READ: Record<PurchaseDocType, string> = {
  ORDER: CORE_PERMISSIONS.purchasing.orderRead,
  RECEIPT: CORE_PERMISSIONS.purchasing.receiptRead,
  BILL: CORE_PERMISSIONS.purchasing.billRead,
  DEBIT_NOTE: CORE_PERMISSIONS.purchasing.billRead,
};

interface RecentCandidate extends DashboardRecentDocument {
  createdAtMs: number;
}

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function num(value: unknown): number {
  return Number(value ?? 0);
}

function str(value: unknown): string {
  return value === null || value === undefined ? '0' : String(value);
}

@Injectable()
export class DashboardService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: ErpDatabase) {}

  async getSummary(
    ctx: RequestContextData,
    query: DashboardSummaryQueryDto,
  ): Promise<DashboardSummary> {
    const asOf = query.asOf ?? todayUtc();
    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
    }
    const branchFilter = query.branchId ?? null;
    const can = (code: string) => hasPermission(ctx.permissions, code);

    const [company] = await this.db
      .select({ baseCurrencyCode: companies.baseCurrencyCode })
      .from(companies)
      .where(eq(companies.id, ctx.companyId))
      .limit(1);
    if (!company) {
      throw new NotFoundException(`Company '${ctx.companyId}' not found`);
    }

    const salesTypes = (Object.keys(SALES_DOC_READ) as SalesDocType[]).filter(
      (t) => can(SALES_DOC_READ[t]),
    );
    const purchaseTypes = (
      Object.keys(PURCHASE_DOC_READ) as PurchaseDocType[]
    ).filter((t) => can(PURCHASE_DOC_READ[t]));
    const canPayments = can(CORE_PERMISSIONS.treasury.paymentRead);
    const canTreasuryAccounts = can(CORE_PERMISSIONS.treasury.accountRead);
    const canInventory =
      can(CORE_PERMISSIONS.inventory.warehouseRead) ||
      can(CORE_PERMISSIONS.inventory.ledgerRead);

    const recent: RecentCandidate[] = [];

    let sales: DashboardSalesSummary | null = null;
    if (salesTypes.length > 0) {
      sales = await this.salesSummary(
        ctx,
        branchFilter,
        asOf,
        salesTypes,
        can(CORE_PERMISSIONS.sales.invoiceRead),
      );
      recent.push(...(await this.recentSales(ctx, branchFilter, salesTypes)));
    }

    let purchasing: DashboardPurchasingSummary | null = null;
    if (purchaseTypes.length > 0) {
      purchasing = await this.purchasingSummary(
        ctx,
        branchFilter,
        asOf,
        purchaseTypes,
        can(CORE_PERMISSIONS.purchasing.billRead),
      );
      recent.push(...(await this.recentPurchases(ctx, branchFilter, purchaseTypes)));
    }

    let treasury: DashboardTreasurySummary | null = null;
    if (canPayments || canTreasuryAccounts) {
      treasury = {
        pendingApprovalCount: canPayments
          ? await this.pendingPayments(ctx, branchFilter)
          : 0,
        accounts: canTreasuryAccounts
          ? await this.treasuryAccounts(
                ctx,
                branchFilter,
                asOf,
                company.baseCurrencyCode,
                can(CORE_PERMISSIONS.accounting.reportRead),
              )
          : [],
      };
      if (canPayments) {
        recent.push(...(await this.recentPayments(ctx, branchFilter)));
      }
    }

    const inventory = canInventory
      ? await this.inventorySummary(
          ctx,
          branchFilter,
          can(CORE_PERMISSIONS.inventory.ledgerRead),
          can(CORE_PERMISSIONS.inventory.warehouseRead),
        )
      : null;

    recent.sort((a, b) => b.createdAtMs - a.createdAtMs);
    const recentDocuments: DashboardRecentDocument[] = recent
      .slice(0, RECENT_LIMIT)
      .map(({ createdAtMs: _ignored, ...doc }) => doc);

    return {
      asOf,
      companyId: ctx.companyId,
      branchId: query.branchId ?? null,
      baseCurrency: company.baseCurrencyCode,
      sales,
      purchasing,
      treasury,
      inventory,
      recentDocuments,
    };
  }

  /**
   * Branch/own-scope conditions mirroring list endpoints (SalesService.listDocuments),
   * plus an explicit branch filter only when the query supplies branchId. A BRANCH/OWN caller with no branches sees nothing.
   */
  private scopeConds(
    ctx: RequestContextData,
    branchFilter: string | null,
    branchCol: ColumnRef,
    ownerCol?: ColumnRef,
  ): SqlCondition[] {
    const conds: SqlCondition[] = [];
    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        conds.push(sql`false`);
      } else {
        conds.push(inArray(branchCol, allowed));
      }
      if (ctx.effectiveScope === 'OWN' && ownerCol) {
        conds.push(eq(ownerCol, ctx.userId));
      }
    }
    if (branchFilter) {
      conds.push(eq(branchCol, branchFilter));
    }
    return conds;
  }

  private monthStart(asOf: string): string {
    return `${asOf.slice(0, 7)}-01`;
  }

  private async salesSummary(
    ctx: RequestContextData,
    branchFilter: string | null,
    asOf: string,
    docTypes: SalesDocType[],
    canInvoice: boolean,
  ): Promise<DashboardSalesSummary> {
    const t = salesDocuments;
    const isInvoice = canInvoice ? sql`${t.docType} = 'INVOICE'` : sql`false`;
    const open = sql`${isInvoice} AND ${t.status} = 'POSTED' AND ${t.docDate} <= ${asOf} AND ${t.grandTotal} - ${t.paidAmount} - ${t.creditedAmount} > 0`;
    const mtd = sql`${isInvoice} AND ${t.status} = 'POSTED' AND ${t.docDate} >= ${this.monthStart(asOf)} AND ${t.docDate} <= ${asOf}`;

    const [row] = await this.db
      .select({
        draftCount: sql<number>`(count(*) FILTER (WHERE ${t.status} = 'DRAFT'))::int`,
        pendingApprovalCount: sql<number>`(count(*) FILTER (WHERE ${t.status} = 'PENDING_APPROVAL'))::int`,
        openInvoiceCount: sql<number>`(count(*) FILTER (WHERE ${open}))::int`,
        receivablesOutstanding: sql<string>`COALESCE(SUM(ROUND((${t.grandTotal} - ${t.paidAmount} - ${t.creditedAmount}) * ${t.exchangeRate}, 4)) FILTER (WHERE ${open}), 0)::text`,
        postedMonthToDate: sql<string>`COALESCE(SUM(ROUND(${t.grandTotal} * ${t.exchangeRate}, 4)) FILTER (WHERE ${mtd}), 0)::text`,
      })
      .from(t)
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          inArray(t.docType, docTypes),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      );

    return {
      draftCount: num(row?.draftCount),
      pendingApprovalCount: num(row?.pendingApprovalCount),
      openInvoiceCount: num(row?.openInvoiceCount),
      receivablesOutstanding: roundMoney(str(row?.receivablesOutstanding)),
      postedMonthToDate: roundMoney(str(row?.postedMonthToDate)),
    };
  }

  private async purchasingSummary(
    ctx: RequestContextData,
    branchFilter: string | null,
    asOf: string,
    docTypes: PurchaseDocType[],
    canBill: boolean,
  ): Promise<DashboardPurchasingSummary> {
    const t = purchaseDocuments;
    const isBill = canBill ? sql`${t.docType} = 'BILL'` : sql`false`;
    const open = sql`${isBill} AND ${t.status} = 'POSTED' AND ${t.docDate} <= ${asOf} AND ${t.grandTotal} - ${t.paidAmount} - ${t.creditedAmount} > 0`;
    const mtd = sql`${isBill} AND ${t.status} = 'POSTED' AND ${t.docDate} >= ${this.monthStart(asOf)} AND ${t.docDate} <= ${asOf}`;

    const [row] = await this.db
      .select({
        draftCount: sql<number>`(count(*) FILTER (WHERE ${t.status} = 'DRAFT'))::int`,
        pendingApprovalCount: sql<number>`(count(*) FILTER (WHERE ${t.status} = 'PENDING_APPROVAL'))::int`,
        openBillCount: sql<number>`(count(*) FILTER (WHERE ${open}))::int`,
        payablesOutstanding: sql<string>`COALESCE(SUM(ROUND((${t.grandTotal} - ${t.paidAmount} - ${t.creditedAmount}) * ${t.exchangeRate}, 4)) FILTER (WHERE ${open}), 0)::text`,
        postedMonthToDate: sql<string>`COALESCE(SUM(ROUND(${t.grandTotal} * ${t.exchangeRate}, 4)) FILTER (WHERE ${mtd}), 0)::text`,
      })
      .from(t)
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          inArray(t.docType, docTypes),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      );

    return {
      draftCount: num(row?.draftCount),
      pendingApprovalCount: num(row?.pendingApprovalCount),
      openBillCount: num(row?.openBillCount),
      payablesOutstanding: roundMoney(str(row?.payablesOutstanding)),
      postedMonthToDate: roundMoney(str(row?.postedMonthToDate)),
    };
  }

  private async pendingPayments(
    ctx: RequestContextData,
    branchFilter: string | null,
  ): Promise<number> {
    const t = paymentEntries;
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(t)
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          eq(t.status, 'PENDING_APPROVAL'),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      );
    return num(row?.count);
  }

  private async treasuryAccounts(
    ctx: RequestContextData,
    branchFilter: string | null,
    asOf: string,
    baseCurrency: string,
    canSeeBalance: boolean,
  ): Promise<DashboardTreasuryAccount[]> {
    const b = bankCashAccounts;
    const accountRows = await this.db
      .select({
        id: b.id,
        code: b.code,
        nameEn: b.nameEn,
        nameAr: b.nameAr,
        currencyCode: b.currencyCode,
        glAccountId: b.glAccountId,
        normalBalance: accounts.normalBalance,
      })
      .from(b)
      .innerJoin(accounts, eq(b.glAccountId, accounts.id))
      .where(
        and(
          eq(b.companyId, ctx.companyId),
          eq(b.isActive, true),
          ...this.scopeConds(ctx, branchFilter, b.branchId),
        ),
      )
      .orderBy(b.code);

    if (accountRows.length === 0) {
      return [];
    }

    if (!canSeeBalance) {
      return accountRows.map((r) => ({
        id: r.id,
        code: r.code,
        nameEn: r.nameEn,
        nameAr: r.nameAr,
        currencyCode: r.currencyCode,
        balance: null,
        balanceCurrency: baseCurrency,
      }));
    }

    // Same journal-line inclusion rule as AccountingReportsService.getTrialBalance:
    // every line of the company's journal entries (no status filter; reversal
    // entries net out), branch/own scoped, posting date <= asOf, base amounts.
    const glIds = [...new Set(accountRows.map((r) => r.glAccountId))];
    const je = journalEntries;
    const lineTotals = await this.db
      .select({
        accountId: journalEntryLines.accountId,
        debit: sql<string>`COALESCE(SUM(${journalEntryLines.baseDebit}), 0)::text`,
        credit: sql<string>`COALESCE(SUM(${journalEntryLines.baseCredit}), 0)::text`,
      })
      .from(journalEntryLines)
      .innerJoin(je, eq(journalEntryLines.journalEntryId, je.id))
      .where(
        and(
          eq(je.companyId, ctx.companyId),
          lte(je.postingDate, asOf),
          inArray(journalEntryLines.accountId, glIds),
          ...this.scopeConds(ctx, branchFilter, je.branchId, je.postedByUserId),
        ),
      )
      .groupBy(journalEntryLines.accountId);

    const byAccount = new Map(lineTotals.map((r) => [r.accountId, r]));
    return accountRows.map((r) => {
      const totals = byAccount.get(r.glAccountId);
      const debit = toDecimal(str(totals?.debit));
      const credit = toDecimal(str(totals?.credit));
      const net: InstanceType<typeof ErpDecimal> =
        r.normalBalance === 'DEBIT' ? debit.minus(credit) : credit.minus(debit);
      return {
        id: r.id,
        code: r.code,
        nameEn: r.nameEn,
        nameAr: r.nameAr,
        currencyCode: r.currencyCode,
        balance: roundMoney(net),
        balanceCurrency: baseCurrency,
      };
    });
  }

  private async inventorySummary(
    ctx: RequestContextData,
    branchFilter: string | null,
    canLedger: boolean,
    canWarehouses: boolean,
  ): Promise<DashboardInventorySummary> {
    const w = warehouses;
    const s = stockBalances;
    const scope = this.scopeConds(ctx, branchFilter, w.branchId);

    // Mirrors the warehouses list guard: the count is only disclosed (and the
    // table only queried) with inventory:warehouse:read; otherwise it is 0.
    const [wh] = canWarehouses
      ? await this.db
          .select({ count: sql<number>`count(*)::int` })
          .from(w)
          .where(
            and(
              eq(w.companyId, ctx.companyId),
              eq(w.isActive, true),
              ...scope,
            ),
          )
      : [];

    if (!canLedger) {
      return {
        warehouseCount: num(wh?.count),
        itemsInStockCount: null,
        stockValue: null,
      };
    }

    const [bal] = await this.db
      .select({
        itemsInStock: sql<number>`(count(DISTINCT ${s.itemId}) FILTER (WHERE ${s.qtyOnHand} > 0))::int`,
        stockValue: sql<string>`COALESCE(SUM(${s.totalValue}), 0)::text`,
      })
      .from(s)
      .innerJoin(w, eq(s.warehouseId, w.id))
      .where(
        and(
          eq(s.companyId, ctx.companyId),
          eq(w.companyId, ctx.companyId),
          ...scope,
        ),
      );

    return {
      warehouseCount: num(wh?.count),
      itemsInStockCount: num(bal?.itemsInStock),
      stockValue: roundMoney(str(bal?.stockValue)),
    };
  }

  private async recentSales(
    ctx: RequestContextData,
    branchFilter: string | null,
    docTypes: SalesDocType[],
  ): Promise<RecentCandidate[]> {
    const t = salesDocuments;
    const rows = await this.db
      .select({
        id: t.id,
        docType: t.docType,
        docNumber: t.docNumber,
        status: t.status,
        docDate: t.docDate,
        partnerNameEn: partners.nameEn,
        partnerNameAr: partners.nameAr,
        grandTotal: t.grandTotal,
        currencyCode: t.currencyCode,
        createdAt: t.createdAt,
      })
      .from(t)
      .leftJoin(partners, eq(t.partnerId, partners.id))
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          inArray(t.docType, docTypes),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      )
      .orderBy(desc(t.createdAt))
      .limit(RECENT_LIMIT);
    return rows.map((r) => ({
      kind: 'SALES' as const,
      id: r.id,
      docType: r.docType,
      docNumber: r.docNumber,
      status: r.status,
      docDate: r.docDate,
      partnerNameEn: r.partnerNameEn ?? null,
      partnerNameAr: r.partnerNameAr ?? null,
      grandTotal: roundMoney(r.grandTotal),
      currencyCode: r.currencyCode,
      createdAtMs: new Date(r.createdAt).getTime(),
    }));
  }

  private async recentPurchases(
    ctx: RequestContextData,
    branchFilter: string | null,
    docTypes: PurchaseDocType[],
  ): Promise<RecentCandidate[]> {
    const t = purchaseDocuments;
    const rows = await this.db
      .select({
        id: t.id,
        docType: t.docType,
        docNumber: t.docNumber,
        status: t.status,
        docDate: t.docDate,
        partnerNameEn: partners.nameEn,
        partnerNameAr: partners.nameAr,
        grandTotal: t.grandTotal,
        currencyCode: t.currencyCode,
        createdAt: t.createdAt,
      })
      .from(t)
      .leftJoin(partners, eq(t.partnerId, partners.id))
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          inArray(t.docType, docTypes),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      )
      .orderBy(desc(t.createdAt))
      .limit(RECENT_LIMIT);
    return rows.map((r) => ({
      kind: 'PURCHASE' as const,
      id: r.id,
      docType: r.docType,
      docNumber: r.docNumber,
      status: r.status,
      docDate: r.docDate,
      partnerNameEn: r.partnerNameEn ?? null,
      partnerNameAr: r.partnerNameAr ?? null,
      grandTotal: roundMoney(r.grandTotal),
      currencyCode: r.currencyCode,
      createdAtMs: new Date(r.createdAt).getTime(),
    }));
  }

  private async recentPayments(
    ctx: RequestContextData,
    branchFilter: string | null,
  ): Promise<RecentCandidate[]> {
    const t = paymentEntries;
    const rows = await this.db
      .select({
        id: t.id,
        docType: t.paymentType,
        docNumber: t.docNumber,
        status: t.status,
        docDate: t.paymentDate,
        partnerNameEn: partners.nameEn,
        partnerNameAr: partners.nameAr,
        grandTotal: t.amount,
        currencyCode: t.currencyCode,
        createdAt: t.createdAt,
      })
      .from(t)
      .leftJoin(partners, eq(t.partnerId, partners.id))
      .where(
        and(
          eq(t.companyId, ctx.companyId),
          ...this.scopeConds(ctx, branchFilter, t.branchId, t.createdByUserId),
        ),
      )
      .orderBy(desc(t.createdAt))
      .limit(RECENT_LIMIT);
    return rows.map((r) => ({
      kind: 'PAYMENT' as const,
      id: r.id,
      docType: r.docType,
      docNumber: r.docNumber,
      status: r.status,
      docDate: r.docDate,
      partnerNameEn: r.partnerNameEn ?? null,
      partnerNameAr: r.partnerNameAr ?? null,
      grandTotal: roundMoney(r.grandTotal),
      currencyCode: r.currencyCode,
      createdAtMs: new Date(r.createdAt).getTime(),
    }));
  }
}
