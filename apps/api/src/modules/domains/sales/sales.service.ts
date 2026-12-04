import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  accounts,
  and,
  asc,
  branches,
  companies,
  desc,
  eq,
  gte,
  inArray,
  journalEntries,
  lte,
  or,
  salesDocumentLines,
  salesDocuments,
  sql,
  stockLedgerEntries,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  type DecimalValue,
  type DocumentStatus,
  type Locale,
  addMoney,
  calculateDocumentTotals,
  calculateLineAmounts,
  convertCurrency,
  encodeZatcaTlvQr,
  hasPermission,
  roundMoney,
  roundQty,
  roundRate,
  subMoney,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  type ErpTransaction,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import {
  assertBranchAccess,
  assertRecordScope,
} from '../../../common/guards/scope.guard';
import { AuditService } from '../../core/audit/audit.service';
import { CustomFieldsService } from '../../core/custom-fields/custom-fields.service';
import { OrgService } from '../../core/org/org.service';
import { PrintingService } from '../../core/printing/printing.service';
import { SequenceService } from '../../core/sequences/sequences.service';
import { WorkflowService } from '../../core/workflow/workflow.service';
import { AccountingConfigService } from '../accounting/accounting-config.service';
import {
  type PostJournalLineInput,
  PostingEngineService,
} from '../accounting/posting-engine.service';
import {
  StockLedgerService,
  type StockValueJournalLine,
} from '../inventory/stock-ledger.service';
import { WarehousesService } from '../inventory/warehouses.service';
import {
  assertFxPlugWithinBound,
  assertMoneyWithinRange,
  assertNoPostedChildren,
  assertQtyWithinCapacity,
  assertQtyWithinRange,
  assertReversalDateNotBeforeOriginal,
  enforceBaseCurrencyRate,
  listPostedChildren,
  loadLineQtyByItem,
  qtyMapFromLines,
  sumPostedChildQtyByItem,
  toBaseAmount,
} from '../commercial-integrity/commercial-integrity';
import { MasterDataService } from '../master-data/master-data.service';
import type {
  CreateSalesDocumentBodyDto,
  ListSalesDocumentsQueryDto,
  PostSalesDocumentDto,
  ReverseSalesDocumentDto,
  UpdateSalesDocumentDto,
  WorkflowCommentBodyDto,
} from './sales.dto';

export type SalesDocType =
  | 'QUOTATION'
  | 'ORDER'
  | 'DELIVERY'
  | 'INVOICE'
  | 'CREDIT_NOTE';

type SalesAction =
  | 'read'
  | 'create'
  | 'update'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'post'
  | 'reverse'
  | 'print';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

const ALL_SALES_DOC_TYPES: readonly SalesDocType[] = [
  'QUOTATION',
  'ORDER',
  'DELIVERY',
  'INVOICE',
  'CREDIT_NOTE',
];

const SEQ_DOC_TYPE_MAP: Record<SalesDocType, string> = {
  QUOTATION: 'SQ',
  ORDER: 'SO',
  DELIVERY: 'DN',
  INVOICE: 'SINV',
  CREDIT_NOTE: 'SCN',
};

const WORKFLOW_DOC_TYPE_MAP: Record<SalesDocType, string> = {
  QUOTATION: 'SALES_QUOTATION',
  ORDER: 'SALES_ORDER',
  DELIVERY: 'DELIVERY_NOTE',
  INVOICE: 'SALES_INVOICE',
  CREDIT_NOTE: 'CREDIT_NOTE',
};

const SALES_DOC_PERMISSION_MAP: Record<
  SalesDocType,
  Record<SalesAction, string>
> = {
  QUOTATION: {
    read: CORE_PERMISSIONS.sales.quotationRead,
    create: CORE_PERMISSIONS.sales.quotationCreate,
    update: CORE_PERMISSIONS.sales.quotationCreate,
    submit: CORE_PERMISSIONS.sales.quotationCreate,
    approve: CORE_PERMISSIONS.sales.quotationCreate,
    reject: CORE_PERMISSIONS.sales.quotationCreate,
    post: CORE_PERMISSIONS.sales.quotationCreate,
    reverse: CORE_PERMISSIONS.sales.quotationCreate,
    print: CORE_PERMISSIONS.sales.quotationRead,
  },
  ORDER: {
    read: CORE_PERMISSIONS.sales.orderRead,
    create: CORE_PERMISSIONS.sales.orderCreate,
    update: CORE_PERMISSIONS.sales.orderCreate,
    submit: CORE_PERMISSIONS.sales.orderCreate,
    approve: CORE_PERMISSIONS.sales.orderCreate,
    reject: CORE_PERMISSIONS.sales.orderCreate,
    post: CORE_PERMISSIONS.sales.orderCreate,
    reverse: CORE_PERMISSIONS.sales.orderCreate,
    print: CORE_PERMISSIONS.sales.orderRead,
  },
  DELIVERY: {
    read: CORE_PERMISSIONS.sales.deliveryRead,
    create: CORE_PERMISSIONS.sales.deliveryPost,
    update: CORE_PERMISSIONS.sales.deliveryPost,
    submit: CORE_PERMISSIONS.sales.deliveryPost,
    approve: CORE_PERMISSIONS.sales.deliveryPost,
    reject: CORE_PERMISSIONS.sales.deliveryPost,
    post: CORE_PERMISSIONS.sales.deliveryPost,
    reverse: CORE_PERMISSIONS.sales.deliveryPost,
    print: CORE_PERMISSIONS.sales.deliveryRead,
  },
  INVOICE: {
    read: CORE_PERMISSIONS.sales.invoiceRead,
    create: CORE_PERMISSIONS.sales.invoiceCreate,
    update: CORE_PERMISSIONS.sales.invoiceUpdate,
    submit: CORE_PERMISSIONS.sales.invoiceSubmit,
    approve: CORE_PERMISSIONS.sales.invoiceApprove,
    reject: CORE_PERMISSIONS.sales.invoiceApprove,
    post: CORE_PERMISSIONS.sales.invoicePost,
    reverse: CORE_PERMISSIONS.sales.invoiceReverse,
    print: CORE_PERMISSIONS.sales.invoicePrint,
  },
  CREDIT_NOTE: {
    read: CORE_PERMISSIONS.sales.invoiceRead,
    create: CORE_PERMISSIONS.sales.invoiceCreate,
    update: CORE_PERMISSIONS.sales.invoiceUpdate,
    submit: CORE_PERMISSIONS.sales.invoiceSubmit,
    approve: CORE_PERMISSIONS.sales.invoiceApprove,
    reject: CORE_PERMISSIONS.sales.invoiceApprove,
    post: CORE_PERMISSIONS.sales.invoicePost,
    reverse: CORE_PERMISSIONS.sales.invoiceReverse,
    print: CORE_PERMISSIONS.sales.invoicePrint,
  },
};

interface LockedSalesDocumentRow {
  id: string;
  company_id: string;
  branch_id: string;
  doc_type: SalesDocType;
  doc_number: string;
  source_document_id: string | null;
  partner_id: string;
  warehouse_id: string | null;
  doc_date: string;
  due_date: string | null;
  status: DocumentStatus;
  current_workflow_step: number;
  currency_code: string;
  exchange_rate: string;
  subtotal: string;
  discount_amount: string;
  tax_total: string;
  grand_total: string;
  paid_amount: string;
  credited_amount: string;
  qr_payload: string | null;
  journal_entry_id: string | null;
  reversed_by_document_id: string | null;
  notes: string | null;
  custom_data: Record<string, unknown>;
  created_by_user_id: string;
  posted_by_user_id: string | null;
  posted_at: Date | null;
  created_at?: Date;
  updated_at?: Date;
}

type SalesDocumentSelect = typeof salesDocuments.$inferSelect;
type SalesDocumentLineSelect = typeof salesDocumentLines.$inferSelect;

interface ComputedSalesLine {
  lineNo: number;
  itemId: string;
  uomId: string;
  description: string | null;
  qty: string;
  baseQty: string;
  unitPrice: string;
  discountAmount: string;
  taxId: string | null;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[];
  }
  if (result && typeof result === 'object' && 'rows' in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as T[];
    }
  }
  return [];
}

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

function mapLockedSalesDoc(row: LockedSalesDocumentRow): SalesDocumentSelect {
  return {
    id: row.id,
    companyId: row.company_id,
    branchId: row.branch_id,
    docType: row.doc_type,
    docNumber: row.doc_number,
    sourceDocumentId: row.source_document_id,
    partnerId: row.partner_id,
    warehouseId: row.warehouse_id,
    docDate: row.doc_date,
    dueDate: row.due_date,
    status: row.status,
    currentWorkflowStep: row.current_workflow_step,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    subtotal: row.subtotal,
    discountAmount: row.discount_amount,
    taxTotal: row.tax_total,
    grandTotal: row.grand_total,
    paidAmount: row.paid_amount,
    creditedAmount: row.credited_amount ?? '0.0000',
    qrPayload: row.qr_payload,
    journalEntryId: row.journal_entry_id,
    reversedByDocumentId: row.reversed_by_document_id,
    notes: row.notes,
    customData: row.custom_data ?? {},
    createdByUserId: row.created_by_user_id,
    postedByUserId: row.posted_by_user_id,
    postedAt: row.posted_at,
    createdAt: row.created_at ?? row.posted_at ?? new Date(),
    updatedAt: row.updated_at ?? new Date(),
  };
}

function accumulateAccountAmount(
  map: Map<string, string>,
  accountId: string,
  amount: DecimalValue,
): void {
  const prev = map.get(accountId) ?? '0.0000';
  map.set(accountId, addMoney(prev, amount));
}

@Injectable()
export class SalesService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly masterDataService: MasterDataService,
    private readonly warehousesService: WarehousesService,
    private readonly stockLedgerService: StockLedgerService,
    private readonly accountingConfigService: AccountingConfigService,
    private readonly postingEngineService: PostingEngineService,
    private readonly orgService: OrgService,
    private readonly sequenceService: SequenceService,
    private readonly workflowService: WorkflowService,
    private readonly customFieldsService: CustomFieldsService,
    private readonly auditService: AuditService,
    private readonly printingService: PrintingService,
  ) {}

  private assertDocTypePermission(
    ctx: RequestContextData,
    docType: SalesDocType,
    action: SalesAction,
  ): void {
    const required = SALES_DOC_PERMISSION_MAP[docType][action];
    if (!hasPermission(ctx.permissions, required)) {
      throw new ForbiddenException(
        `Missing required permission for ${docType} ${action}: ${required}`,
      );
    }
  }

  private async lockDocumentForUpdate(
    tx: ErpTransaction,
    companyId: string,
    id: string,
  ): Promise<SalesDocumentSelect> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_type, doc_number,
                 source_document_id, partner_id, warehouse_id,
                 doc_date, due_date, status, current_workflow_step,
                 currency_code, exchange_rate, subtotal, discount_amount,
                 tax_total, grand_total, paid_amount, credited_amount, qr_payload,
                 journal_entry_id, reversed_by_document_id, notes,
                 custom_data, created_by_user_id, posted_by_user_id, posted_at,
                 created_at, updated_at
          FROM sales_documents
          WHERE id = ${id} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedSalesDocumentRow>(res)[0];
    if (!locked) {
      throw new NotFoundException('Sales document not found');
    }
    return mapLockedSalesDoc(locked);
  }

  private async resolveBranchId(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    requestedBranchId?: string,
  ): Promise<string> {
    const scopedFallbackBranchId =
      ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN'
        ? resolveAllowedBranchIds(ctx)[0]
        : undefined;
    const candidateId =
      requestedBranchId ?? ctx.activeBranchId ?? scopedFallbackBranchId ?? undefined;
    if (candidateId) {
      assertBranchAccess(ctx, candidateId);
      const [branch] = await txOrDb
        .select({ id: branches.id, isActive: branches.isActive })
        .from(branches)
        .where(
          and(
            eq(branches.id, candidateId),
            eq(branches.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new NotFoundException(
          `Branch '${candidateId}' not found in active company`,
        );
      }
      if (!branch.isActive) {
        throw new UnprocessableEntityException(
          `Branch '${candidateId}' is inactive`,
        );
      }
      return branch.id;
    }

    const [hqBranch] = await txOrDb
      .select({ id: branches.id })
      .from(branches)
      .where(
        and(
          eq(branches.companyId, ctx.companyId),
          eq(branches.isActive, true),
        ),
      )
      .orderBy(desc(branches.isHeadquarters), asc(branches.code))
      .limit(1);

    if (!hqBranch) {
      throw new UnprocessableEntityException(
        'No active branch configured for active company',
      );
    }

    assertBranchAccess(ctx, hqBranch.id);
    return hqBranch.id;
  }

  private async validateSalesPartner(
    txOrDb: DbExecutor,
    companyId: string,
    partnerId: string,
  ) {
    const partner = await this.masterDataService.getPartnerOrThrow(
      txOrDb,
      companyId,
      partnerId,
    );
    if (!partner.isActive) {
      throw new UnprocessableEntityException(
        `Partner '${partner.code}' is inactive`,
      );
    }
    if (
      partner.partnerType !== 'CUSTOMER' &&
      partner.partnerType !== 'BOTH'
    ) {
      throw new UnprocessableEntityException(
        `Partner '${partner.code}' (${partner.partnerType}) cannot be used on sales documents; partnerType must be CUSTOMER or BOTH`,
      );
    }
    return partner;
  }

  private async validateWarehouseIfRequiredOrProvided(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    docType: SalesDocType,
    warehouseId: string | null | undefined,
  ): Promise<string | null> {
    if (docType === 'DELIVERY' && !warehouseId) {
      throw new BadRequestException(
        'warehouseId is required for DELIVERY sales documents',
      );
    }
    if (!warehouseId) {
      return null;
    }
    const wh = await this.warehousesService.getWarehouseOrThrow(
      txOrDb,
      ctx.companyId,
      warehouseId,
    );
    if (!wh.isActive) {
      throw new UnprocessableEntityException(
        `Warehouse '${wh.code}' is inactive`,
      );
    }
    assertBranchAccess(ctx, wh.branchId);
    return wh.id;
  }

  private async validateSourceDocumentLineage(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    docType: SalesDocType,
    partnerId: string,
    sourceDocumentId: string | null | undefined,
  ): Promise<SalesDocumentSelect | null> {
    if (!sourceDocumentId) {
      return null;
    }
    if (docType === 'QUOTATION') {
      throw new BadRequestException(
        'QUOTATION documents cannot reference a sourceDocumentId',
      );
    }

    const [sourceDoc] = await txOrDb
      .select()
      .from(salesDocuments)
      .where(
        and(
          eq(salesDocuments.id, sourceDocumentId),
          eq(salesDocuments.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!sourceDoc) {
      throw new NotFoundException(
        `Source sales document '${sourceDocumentId}' not found`,
      );
    }

    assertRecordScope(ctx, {
      companyId: sourceDoc.companyId,
      branchId: sourceDoc.branchId,
      createdByUserId: sourceDoc.createdByUserId,
    });

    if (sourceDoc.status === 'REVERSED') {
      throw new ConflictException(
        'Cannot link to a REVERSED source sales document',
      );
    }

    if (sourceDoc.partnerId !== partnerId) {
      throw new UnprocessableEntityException(
        'sourceDocumentId partner does not match document partnerId',
      );
    }

    const allowedSources: Record<
      Exclude<SalesDocType, 'QUOTATION'>,
      SalesDocType[]
    > = {
      ORDER: ['QUOTATION'],
      DELIVERY: ['ORDER', 'QUOTATION'],
      INVOICE: ['DELIVERY', 'ORDER', 'QUOTATION'],
      CREDIT_NOTE: ['INVOICE'],
    };

    if (!allowedSources[docType].includes(sourceDoc.docType)) {
      throw new UnprocessableEntityException(
        `Invalid sourceDocumentId docType '${sourceDoc.docType}' for '${docType}'`,
      );
    }

    if (
      docType === 'INVOICE' &&
      sourceDoc.docType === 'DELIVERY' &&
      sourceDoc.status !== 'POSTED'
    ) {
      throw new ConflictException(
        'Source DELIVERY document must be POSTED before invoicing',
      );
    }

    if (docType === 'CREDIT_NOTE' && sourceDoc.status !== 'POSTED') {
      throw new ConflictException(
        'Source INVOICE document must be POSTED before issuing a CREDIT_NOTE',
      );
    }

    return sourceDoc;
  }

  private assertCreditNoteCurrencyMatchesInvoice(
    docType: SalesDocType,
    sourceDoc: SalesDocumentSelect | null,
    currencyCode: string,
  ): void {
    if (
      docType === 'CREDIT_NOTE' &&
      sourceDoc &&
      sourceDoc.currencyCode.toUpperCase() !== currencyCode.toUpperCase()
    ) {
      throw new UnprocessableEntityException(
        `CREDIT_NOTE currency ${currencyCode} must match the source INVOICE currency ${sourceDoc.currencyCode}`,
      );
    }
  }

  /**
   * A credit note reverses the invoice at the invoice's own rate (R2 m5): any other rate would
   * leave a permanent FX difference between AR and the credit it clears. Omitted rates are
   * inherited from the invoice (see inheritedCreditNoteRate); an explicit different rate is a 422.
   */
  private assertCreditNoteRateMatchesInvoice(
    docType: SalesDocType,
    sourceDoc: SalesDocumentSelect | null,
    exchangeRate: string,
  ): void {
    if (
      docType === 'CREDIT_NOTE' &&
      sourceDoc &&
      !toDecimal(roundRate(sourceDoc.exchangeRate)).equals(
        toDecimal(roundRate(exchangeRate)),
      )
    ) {
      throw new UnprocessableEntityException(
        `CREDIT_NOTE exchangeRate ${exchangeRate} must equal the source INVOICE ${sourceDoc.docNumber} exchangeRate ${sourceDoc.exchangeRate}`,
      );
    }
  }

  private async resolveCurrencyAndRate(
    txOrDb: DbExecutor,
    companyId: string,
    docDate: string,
    requestedCurrencyCode?: string,
    requestedExchangeRate?: string,
    inheritedExchangeRate?: string,
  ): Promise<{
    company: typeof companies.$inferSelect;
    currencyCode: string;
    exchangeRate: string;
  }> {
    const [company] = await txOrDb
      .select()
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1);

    if (!company) {
      throw new NotFoundException(`Company '${companyId}' not found`);
    }

    const currencyCode = (
      requestedCurrencyCode ?? company.baseCurrencyCode
    ).toUpperCase();

    let exchangeRate: string;
    // Base-currency documents are always rate 1; any other supplied rate is rejected.
    // Foreign-currency documents keep a client-supplied rate (or the dated rate table).
    const baseRate = enforceBaseCurrencyRate(
      currencyCode,
      company.baseCurrencyCode,
      requestedExchangeRate,
    );
    if (baseRate) {
      exchangeRate = baseRate;
    } else if (
      requestedExchangeRate !== undefined ||
      inheritedExchangeRate !== undefined
    ) {
      const dRate = toDecimal(
        (requestedExchangeRate ?? inheritedExchangeRate) as string,
      );
      if (dRate.lte(0)) {
        throw new BadRequestException('exchangeRate must be greater than zero');
      }
      exchangeRate = roundRate(dRate);
    } else {
      exchangeRate = await this.accountingConfigService.resolveExchangeRate(
        txOrDb,
        companyId,
        currencyCode,
        company.baseCurrencyCode,
        docDate,
      );
    }

    return { company, currencyCode, exchangeRate };
  }

  private async buildComputedLines(
    txOrDb: DbExecutor,
    companyId: string,
    rawLines: CreateSalesDocumentBodyDto['lines'],
  ): Promise<{
    computedLines: ComputedSalesLine[];
    totals: ReturnType<typeof calculateDocumentTotals>;
  }> {
    const computedLines: ComputedSalesLine[] = [];

    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i]!;
      const item = await this.masterDataService.getItemOrThrow(
        txOrDb,
        companyId,
        line.itemId,
      );
      if (!item.isActive) {
        throw new UnprocessableEntityException(
          `Item '${item.sku}' is inactive`,
        );
      }

      const converted = await this.masterDataService.convertToBaseQty(txOrDb, {
        companyId,
        itemId: line.itemId,
        uomId: line.uomId,
        qty: line.qty,
      });

      assertQtyWithinRange(line.qty, `Line ${i + 1} qty`);
      assertQtyWithinRange(converted.baseQty, `Line ${i + 1} base quantity`);
      assertMoneyWithinRange(line.unitPrice, `Line ${i + 1} unitPrice`);
      assertMoneyWithinRange(
        line.discountAmount ?? '0',
        `Line ${i + 1} discountAmount`,
      );

      let resolvedTaxRate = '0.000000';
      let resolvedTaxId: string | null = null;
      if (line.taxId) {
        const tax = await this.accountingConfigService.getTaxRateOrThrow(
          txOrDb,
          companyId,
          line.taxId,
        );
        if (!tax.isActive) {
          throw new UnprocessableEntityException(
            `Tax rate '${tax.code}' is inactive`,
          );
        }
        resolvedTaxId = tax.id;
        resolvedTaxRate = roundRate(tax.rate);
      }

      let amounts: ReturnType<typeof calculateLineAmounts>;
      try {
        amounts = calculateLineAmounts({
          qty: line.qty,
          unitPrice: line.unitPrice,
          discountAmount: line.discountAmount ?? '0.0000',
          taxRatePercent: resolvedTaxRate,
        });
      } catch (err) {
        if (err instanceof RangeError) {
          throw new BadRequestException(
            `Line ${i + 1}: ${err.message}`,
          );
        }
        throw err;
      }

      assertMoneyWithinRange(amounts.lineSubtotal, `Line ${i + 1} subtotal`);
      assertMoneyWithinRange(amounts.taxAmount, `Line ${i + 1} taxAmount`);
      assertMoneyWithinRange(amounts.lineTotal, `Line ${i + 1} lineTotal`);

      computedLines.push({
        lineNo: i + 1,
        itemId: line.itemId,
        uomId: line.uomId,
        description: line.description?.trim() || item.nameEn,
        qty: roundQty(line.qty),
        baseQty: converted.baseQty,
        unitPrice: roundMoney(line.unitPrice),
        discountAmount: amounts.discountAmount,
        taxId: resolvedTaxId,
        taxRate: resolvedTaxRate,
        taxAmount: amounts.taxAmount,
        lineTotal: amounts.lineTotal,
      });
    }

    const totals = calculateDocumentTotals(
      computedLines.map((l) => ({
        lineSubtotal: addMoney(
          subMoney(l.lineTotal, l.taxAmount),
          l.discountAmount,
        ),
        discountAmount: l.discountAmount,
        taxAmount: l.taxAmount,
        lineTotal: l.lineTotal,
      })),
    );

    assertMoneyWithinRange(totals.subtotal, 'Document subtotal');
    assertMoneyWithinRange(totals.discountTotal, 'Document discountAmount');
    assertMoneyWithinRange(totals.taxTotal, 'Document taxTotal');
    assertMoneyWithinRange(totals.grandTotal, 'Document grandTotal');

    return { computedLines, totals };
  }

  private async resolveCompanyAccountId(
    tx: ErpTransaction,
    companyId: string,
    opts: {
      preferredAccountId?: string | null;
      subTypes: readonly string[];
      fallbackCodes: readonly string[];
      label: string;
    },
  ): Promise<string> {
    const companyAccounts = await tx
      .select({
        id: accounts.id,
        code: accounts.code,
        subType: accounts.subType,
        isGroup: accounts.isGroup,
        isActive: accounts.isActive,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, companyId),
          eq(accounts.isActive, true),
          eq(accounts.isGroup, false),
        ),
      );

    if (opts.preferredAccountId) {
      const preferred = companyAccounts.find(
        (a) => a.id === opts.preferredAccountId,
      );
      if (preferred) {
        return preferred.id;
      }
    }

    for (const subType of opts.subTypes) {
      const match = companyAccounts.find((a) => a.subType === subType);
      if (match) {
        return match.id;
      }
    }

    for (const code of opts.fallbackCodes) {
      const match = companyAccounts.find((a) => a.code === code);
      if (match) {
        return match.id;
      }
    }

    throw new UnprocessableEntityException(
      `No active leaf GL account found for ${opts.label}`,
    );
  }

  async listDocuments(
    ctx: RequestContextData,
    query: ListSalesDocumentsQueryDto,
  ) {
    if (query.docType) {
      this.assertDocTypePermission(ctx, query.docType, 'read');
    }

    const allowedDocTypes = query.docType
      ? [query.docType]
      : ALL_SALES_DOC_TYPES.filter((dt) =>
          hasPermission(ctx.permissions, SALES_DOC_PERMISSION_MAP[dt].read),
        );

    if (allowedDocTypes.length === 0) {
      return {
        items: [],
        total: 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    }

    const conditions: SqlCondition[] = [
      eq(salesDocuments.companyId, ctx.companyId),
      inArray(salesDocuments.docType, allowedDocTypes),
    ];

    if (ctx.effectiveScope === 'BRANCH') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          items: [],
          total: 0,
          page: query.page,
          pageSize: query.pageSize,
        };
      }
      conditions.push(inArray(salesDocuments.branchId, allowed));
    } else if (ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          items: [],
          total: 0,
          page: query.page,
          pageSize: query.pageSize,
        };
      }
      conditions.push(inArray(salesDocuments.branchId, allowed));
      conditions.push(eq(salesDocuments.createdByUserId, ctx.userId));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(salesDocuments.branchId, query.branchId));
    }
    if (query.status) {
      conditions.push(eq(salesDocuments.status, query.status));
    }
    if (query.partnerId) {
      conditions.push(eq(salesDocuments.partnerId, query.partnerId));
    }

    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) {
      conditions.push(gte(salesDocuments.docDate, from));
    }
    if (to) {
      conditions.push(lte(salesDocuments.docDate, to));
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      const searchCond = or(
        sql`${salesDocuments.docNumber} ILIKE ${pattern}`,
        sql`COALESCE(${salesDocuments.notes}, '') ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(salesDocuments)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(salesDocuments)
      .where(whereClause)
      .orderBy(desc(salesDocuments.docDate), desc(salesDocuments.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: countRow?.count ?? rows.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getDocumentById(ctx: RequestContextData, id: string) {
    const [doc] = await this.db
      .select()
      .from(salesDocuments)
      .where(
        and(
          eq(salesDocuments.id, id),
          eq(salesDocuments.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new NotFoundException('Sales document not found');
    }

    assertRecordScope(ctx, {
      companyId: doc.companyId,
      branchId: doc.branchId,
      createdByUserId: doc.createdByUserId,
    });
    this.assertDocTypePermission(ctx, doc.docType, 'read');

    const lines = await this.db
      .select()
      .from(salesDocumentLines)
      .where(eq(salesDocumentLines.documentId, doc.id))
      .orderBy(asc(salesDocumentLines.lineNo));

    return { ...doc, lines };
  }

  async createDocument(
    ctx: RequestContextData,
    dto: CreateSalesDocumentBodyDto,
  ) {
    this.assertDocTypePermission(ctx, dto.docType, 'create');

    if (dto.dueDate && dto.dueDate < dto.docDate) {
      throw new BadRequestException('dueDate must be on or after docDate');
    }

    return withTransaction(this.db, async (tx) => {
      const branchId = await this.resolveBranchId(tx, ctx, dto.branchId);
      await this.validateSalesPartner(tx, ctx.companyId, dto.partnerId);
      const warehouseId = await this.validateWarehouseIfRequiredOrProvided(
        tx,
        ctx,
        dto.docType,
        dto.warehouseId,
      );
      const createSourceDoc = await this.validateSourceDocumentLineage(
        tx,
        ctx,
        dto.docType,
        dto.partnerId,
        dto.sourceDocumentId,
      );

      const validatedCustomData =
        await this.customFieldsService.validateCustomData(
          tx,
          ctx.companyId,
          'sales_document',
          dto.customData ?? {},
          { allowUnknownKeys: true },
        );

      const { currencyCode, exchangeRate } = await this.resolveCurrencyAndRate(
        tx,
        ctx.companyId,
        dto.docDate,
        dto.currencyCode,
        dto.exchangeRate,
        dto.docType === 'CREDIT_NOTE' && createSourceDoc
          ? createSourceDoc.exchangeRate
          : undefined,
      );

      this.assertCreditNoteCurrencyMatchesInvoice(
        dto.docType,
        createSourceDoc,
        currencyCode,
      );
      this.assertCreditNoteRateMatchesInvoice(
        dto.docType,
        createSourceDoc,
        exchangeRate,
      );

      const { computedLines, totals } = await this.buildComputedLines(
        tx,
        ctx.companyId,
        dto.lines,
      );
      assertMoneyWithinRange(
        toBaseAmount(totals.grandTotal, exchangeRate),
        'Document grandTotal in base currency',
      );

      const seqDocType = SEQ_DOC_TYPE_MAP[dto.docType];
      // Drafts may be dated in any fiscal year (period enforcement happens on post), so
      // provision the (branch, docType, fiscalYear) counter idempotently before allocating.
      await this.sequenceService.ensureSequence(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: seqDocType,
        fiscalYear: Number(dto.docDate.slice(0, 4)),
        prefix: seqDocType,
        padding: 5,
      });
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: seqDocType,
        date: dto.docDate,
      });

      const [created] = await tx
        .insert(salesDocuments)
        .values({
          companyId: ctx.companyId,
          branchId,
          docType: dto.docType,
          docNumber: formattedNumber,
          sourceDocumentId: dto.sourceDocumentId ?? null,
          partnerId: dto.partnerId,
          warehouseId,
          docDate: dto.docDate,
          dueDate: dto.dueDate ?? null,
          status: 'DRAFT',
          currentWorkflowStep: 0,
          currencyCode,
          exchangeRate,
          subtotal: totals.subtotal,
          discountAmount: totals.discountTotal,
          taxTotal: totals.taxTotal,
          grandTotal: totals.grandTotal,
          paidAmount: '0.0000',
          creditedAmount: '0.0000',
          qrPayload: null,
          journalEntryId: null,
          reversedByDocumentId: null,
          notes: dto.notes ?? null,
          customData: validatedCustomData,
          createdByUserId: ctx.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to insert sales document');
      }

      const insertedLines = await tx
        .insert(salesDocumentLines)
        .values(
          computedLines.map((line) => ({
            documentId: created.id,
            lineNo: line.lineNo,
            itemId: line.itemId,
            uomId: line.uomId,
            description: line.description,
            qty: line.qty,
            baseQty: line.baseQty,
            unitPrice: line.unitPrice,
            discountAmount: line.discountAmount,
            taxId: line.taxId,
            taxRate: line.taxRate,
            taxAmount: line.taxAmount,
            lineTotal: line.lineTotal,
          })),
        )
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId,
        actorUserId: ctx.userId,
        entityType: 'sales_document',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          docType: created.docType,
          docNumber: created.docNumber,
          partnerId: created.partnerId,
          grandTotal: created.grandTotal,
          status: created.status,
          customData: created.customData,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return { ...created, lines: insertedLines };
    });
  }

  async updateDocument(
    ctx: RequestContextData,
    id: string,
    dto: UpdateSalesDocumentDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const existing = await this.lockDocumentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: existing.companyId,
        branchId: existing.branchId,
        createdByUserId: existing.createdByUserId,
      });
      this.assertDocTypePermission(ctx, existing.docType, 'update');

      if (existing.status !== 'DRAFT') {
        throw new ConflictException(
          `Cannot modify sales document in status '${existing.status}'; only DRAFT documents can be updated`,
        );
      }

      const nextDocDate = dto.docDate ?? existing.docDate;
      const nextDueDate =
        dto.dueDate !== undefined ? dto.dueDate : existing.dueDate;
      if (nextDueDate && nextDueDate < nextDocDate) {
        throw new BadRequestException('dueDate must be on or after docDate');
      }

      const nextPartnerId = dto.partnerId ?? existing.partnerId;
      if (dto.partnerId !== undefined) {
        await this.validateSalesPartner(tx, ctx.companyId, nextPartnerId);
      }

      const nextWarehouseId =
        dto.warehouseId !== undefined ? dto.warehouseId : existing.warehouseId;
      await this.validateWarehouseIfRequiredOrProvided(
        tx,
        ctx,
        existing.docType,
        nextWarehouseId,
      );

      const nextSourceDocId =
        dto.sourceDocumentId !== undefined
          ? dto.sourceDocumentId
          : existing.sourceDocumentId;
      let updateSourceDoc: SalesDocumentSelect | null = null;
      if (
        dto.sourceDocumentId !== undefined ||
        dto.partnerId !== undefined
      ) {
        updateSourceDoc = await this.validateSourceDocumentLineage(
          tx,
          ctx,
          existing.docType,
          nextPartnerId,
          nextSourceDocId,
        );
      }

      const nextCustomData =
        dto.customData !== undefined
          ? await this.customFieldsService.validateCustomData(
              tx,
              ctx.companyId,
              'sales_document',
              dto.customData,
              { allowUnknownKeys: true },
            )
          : existing.customData;

      // A credit note's currency/rate are tied to its invoice even when only those fields change
      // (R2 m5): load the invoice when the lineage block above did not.
      let rateSourceDoc = updateSourceDoc;
      if (
        !rateSourceDoc &&
        existing.docType === 'CREDIT_NOTE' &&
        nextSourceDocId
      ) {
        [rateSourceDoc = null] = await tx
          .select()
          .from(salesDocuments)
          .where(
            and(
              eq(salesDocuments.id, nextSourceDocId),
              eq(salesDocuments.companyId, ctx.companyId),
            ),
          )
          .limit(1);
      }
      const nextCurrencyForRate = (
        dto.currencyCode ?? existing.currencyCode
      ).toUpperCase();
      const { currencyCode, exchangeRate } = await this.resolveCurrencyAndRate(
        tx,
        ctx.companyId,
        nextDocDate,
        dto.currencyCode ?? existing.currencyCode,
        dto.exchangeRate,
        existing.docType === 'CREDIT_NOTE' &&
          rateSourceDoc &&
          rateSourceDoc.currencyCode.toUpperCase() === nextCurrencyForRate
          ? rateSourceDoc.exchangeRate
          : dto.currencyCode &&
              dto.currencyCode.toUpperCase() !==
                existing.currencyCode.toUpperCase()
            ? undefined
            : existing.exchangeRate,
      );

      this.assertCreditNoteCurrencyMatchesInvoice(
        existing.docType,
        rateSourceDoc,
        currencyCode,
      );
      this.assertCreditNoteRateMatchesInvoice(
        existing.docType,
        rateSourceDoc,
        exchangeRate,
      );

      let subtotal = existing.subtotal;
      let discountAmount = existing.discountAmount;
      let taxTotal = existing.taxTotal;
      let grandTotal = existing.grandTotal;
      let finalLines: SalesDocumentLineSelect[];

      if (dto.lines) {
        const computed = await this.buildComputedLines(
          tx,
          ctx.companyId,
          dto.lines,
        );
        subtotal = computed.totals.subtotal;
        discountAmount = computed.totals.discountTotal;
        taxTotal = computed.totals.taxTotal;
        grandTotal = computed.totals.grandTotal;

        await tx
          .delete(salesDocumentLines)
          .where(eq(salesDocumentLines.documentId, existing.id));

        finalLines = await tx
          .insert(salesDocumentLines)
          .values(
            computed.computedLines.map((line) => ({
              documentId: existing.id,
              lineNo: line.lineNo,
              itemId: line.itemId,
              uomId: line.uomId,
              description: line.description,
              qty: line.qty,
              baseQty: line.baseQty,
              unitPrice: line.unitPrice,
              discountAmount: line.discountAmount,
              taxId: line.taxId,
              taxRate: line.taxRate,
              taxAmount: line.taxAmount,
              lineTotal: line.lineTotal,
            })),
          )
          .returning();
      } else {
        finalLines = await tx
          .select()
          .from(salesDocumentLines)
          .where(eq(salesDocumentLines.documentId, existing.id))
          .orderBy(asc(salesDocumentLines.lineNo));
      }

      assertMoneyWithinRange(
        toBaseAmount(grandTotal, exchangeRate),
        'Document grandTotal in base currency',
      );

      const [updated] = await tx
        .update(salesDocuments)
        .set({
          sourceDocumentId: nextSourceDocId,
          partnerId: nextPartnerId,
          warehouseId: nextWarehouseId ?? null,
          docDate: nextDocDate,
          dueDate: nextDueDate ?? null,
          currencyCode,
          exchangeRate,
          subtotal,
          discountAmount,
          taxTotal,
          grandTotal,
          notes: dto.notes !== undefined ? dto.notes : existing.notes,
          customData: nextCustomData,
          updatedAt: new Date(),
        })
        .where(eq(salesDocuments.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: existing.branchId,
        actorUserId: ctx.userId,
        entityType: 'sales_document',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          partnerId: existing.partnerId,
          grandTotal: existing.grandTotal,
          docDate: existing.docDate,
        },
        afterData: {
          partnerId: updated?.partnerId ?? nextPartnerId,
          grandTotal: updated?.grandTotal ?? grandTotal,
          docDate: updated?.docDate ?? nextDocDate,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return { ...(updated ?? existing), lines: finalLines };
    });
  }

  private async runWorkflowTransitionInTx(
    tx: ErpTransaction,
    ctx: RequestContextData,
    doc: SalesDocumentSelect,
    action: 'SUBMIT' | 'APPROVE' | 'REJECT',
    dto: WorkflowCommentBodyDto,
  ) {
    const wf = await this.workflowService.transition(tx, {
      companyId: ctx.companyId,
      branchId: doc.branchId,
      docType: WORKFLOW_DOC_TYPE_MAP[doc.docType],
      docId: doc.id,
      currentStatus: doc.status,
      currentStep: doc.currentWorkflowStep,
      action,
      actorUserId: ctx.userId,
      actorRoleIds: ctx.roleIds,
      allowAdminOverride: ctx.roles.includes('ADMIN'),
      amount: toBaseAmount(doc.grandTotal, doc.exchangeRate),
      comment: dto.comment,
    });

    const [updated] = await tx
      .update(salesDocuments)
      .set({
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
        updatedAt: new Date(),
      })
      .where(eq(salesDocuments.id, doc.id))
      .returning();

    await this.auditService.log(tx, {
      companyId: ctx.companyId,
      branchId: doc.branchId,
      actorUserId: ctx.userId,
      entityType: 'sales_document',
      entityId: doc.id,
      action,
      beforeData: {
        status: doc.status,
        currentWorkflowStep: doc.currentWorkflowStep,
      },
      afterData: {
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
        comment: dto.comment ?? null,
      },
      correlationId: ctx.correlationId,
      ipAddress: ctx.ipAddress ?? null,
    });

    return (
      updated ?? {
        ...doc,
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
      }
    );
  }

  private async transitionWorkflowAction(
    ctx: RequestContextData,
    id: string,
    action: 'SUBMIT' | 'APPROVE' | 'REJECT',
    dto: WorkflowCommentBodyDto,
  ) {
    const permissionAction: SalesAction =
      action === 'SUBMIT'
        ? 'submit'
        : action === 'APPROVE'
          ? 'approve'
          : 'reject';

    return withTransaction(this.db, async (tx) => {
      const doc = await this.lockDocumentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: doc.companyId,
        branchId: doc.branchId,
        createdByUserId: doc.createdByUserId,
      });
      this.assertDocTypePermission(ctx, doc.docType, permissionAction);

      return this.runWorkflowTransitionInTx(tx, ctx, doc, action, dto);
    });
  }

  async submitDocument(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return this.transitionWorkflowAction(ctx, id, 'SUBMIT', dto);
  }

  async approveDocument(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const doc = await this.lockDocumentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: doc.companyId,
        branchId: doc.branchId,
        createdByUserId: doc.createdByUserId,
      });
      this.assertDocTypePermission(ctx, doc.docType, 'approve');

      if (doc.status === 'APPROVED' && doc.currentWorkflowStep === 0) {
        const lines = await tx
          .select()
          .from(salesDocumentLines)
          .where(eq(salesDocumentLines.documentId, doc.id))
          .orderBy(asc(salesDocumentLines.lineNo));

        await this.auditService.log(tx, {
          companyId: ctx.companyId,
          branchId: doc.branchId,
          actorUserId: ctx.userId,
          entityType: 'sales_document',
          entityId: doc.id,
          action: 'APPROVE',
          beforeData: {
            status: doc.status,
            currentWorkflowStep: doc.currentWorkflowStep,
          },
          afterData: {
            status: doc.status,
            currentWorkflowStep: doc.currentWorkflowStep,
            comment: dto.comment ?? null,
            idempotent: true,
          },
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });

        return { ...doc, lines };
      }

      return this.runWorkflowTransitionInTx(tx, ctx, doc, 'APPROVE', dto);
    });
  }

  async rejectDocument(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return this.transitionWorkflowAction(ctx, id, 'REJECT', dto);
  }

  private async resolveOriginalPostingDate(
    tx: ErpTransaction,
    ctx: RequestContextData,
    doc: SalesDocumentSelect,
  ): Promise<string | null> {
    if (doc.journalEntryId) {
      const [je] = await tx
        .select({ postingDate: journalEntries.postingDate })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.id, doc.journalEntryId),
            eq(journalEntries.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (je) {
        return je.postingDate;
      }
    }
    const [entry] = await tx
      .select({ postingDate: stockLedgerEntries.postingDate })
      .from(stockLedgerEntries)
      .where(
        and(
          eq(stockLedgerEntries.companyId, ctx.companyId),
          eq(stockLedgerEntries.voucherType, SEQ_DOC_TYPE_MAP[doc.docType]),
          eq(stockLedgerEntries.voucherId, doc.id),
          eq(stockLedgerEntries.isReversal, false),
        ),
      )
      .limit(1);
    return entry?.postingDate ?? null;
  }

  /**
   * Source-document lineage integrity, evaluated at POST time while the source
   * document row is locked FOR UPDATE (so concurrent siblings serialise).
   * Quantities are compared in item base UoM.
   */
  private async enforceLineageOnPost(
    tx: ErpTransaction,
    ctx: RequestContextData,
    doc: SalesDocumentSelect,
    sourceDoc: SalesDocumentSelect | null,
    lines: SalesDocumentLineSelect[],
  ): Promise<void> {
    const companyId = ctx.companyId;
    const requested = qtyMapFromLines(lines);

    if (doc.docType === 'CREDIT_NOTE') {
      await this.applyCreditNoteToInvoice(tx, doc, sourceDoc, requested);
      return;
    }

    if (!sourceDoc) {
      return;
    }

    if (doc.docType === 'DELIVERY' && sourceDoc.docType === 'ORDER') {
      // A stock-moving INVOICE already issued from this ORDER deducted the goods.
      assertNoPostedChildren(
        await listPostedChildren(tx, 'sales', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'INVOICE',
          warehouseOnly: true,
        }),
        'Cannot post DELIVERY: the source ORDER already has a stock-deducting INVOICE posted (stock would be deducted twice)',
      );
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'sales', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'sales', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'DELIVERY',
        }),
        capacityLabel: 'ordered',
        usedLabel: 'delivered',
      });
      return;
    }

    if (doc.docType === 'INVOICE' && sourceDoc.docType === 'ORDER') {
      if (doc.warehouseId) {
        // Invoice with a warehouse deducts stock itself (see shouldAdjustStock);
        // it must not coexist with deliveries of the same order.
        assertNoPostedChildren(
          await listPostedChildren(tx, 'sales', {
            companyId,
            sourceId: sourceDoc.id,
            excludeId: doc.id,
            docType: 'DELIVERY',
          }),
          'Cannot post a stock-deducting INVOICE on an ORDER that already has POSTED deliveries (stock would be deducted twice); invoice the delivery instead or remove the warehouse',
        );
      }
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'sales', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'sales', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'INVOICE',
          viaDocType: 'DELIVERY',
        }),
        capacityLabel: 'ordered',
        usedLabel: 'invoiced',
      });
      return;
    }

    if (doc.docType === 'INVOICE' && sourceDoc.docType === 'DELIVERY') {
      assertNoPostedChildren(
        await listPostedChildren(tx, 'sales', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'INVOICE',
        }),
        'The source DELIVERY has already been invoiced',
      );
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'sales', sourceDoc.id),
        used: new Map(),
        capacityLabel: 'delivered',
        usedLabel: 'invoiced',
      });

      if (sourceDoc.sourceDocumentId) {
        // Order-level cap across all deliveries; lock the ORDER so invoices
        // raised from different deliveries of it serialise.
        const order = await this.lockDocumentForUpdate(
          tx,
          companyId,
          sourceDoc.sourceDocumentId,
        );
        if (order.docType === 'ORDER') {
          assertQtyWithinCapacity({
            requested,
            capacity: await loadLineQtyByItem(tx, 'sales', order.id),
            used: await sumPostedChildQtyByItem(tx, 'sales', {
              companyId,
              sourceId: order.id,
              excludeId: doc.id,
              docType: 'INVOICE',
              viaDocType: 'DELIVERY',
            }),
            capacityLabel: 'ordered',
            usedLabel: 'invoiced',
          });
        }
      }
    }
  }

  /**
   * CREDIT_NOTE -> INVOICE: validates the credit against the source invoice and
   * increments sales_documents.credited_amount (open balance =
   * grandTotal - paidAmount - creditedAmount) under the invoice row lock.
   *
   * A credit is REFUSED (409) when it would drive the open balance below zero, i.e. when
   * grandTotal - paidAmount - (alreadyCredited + thisCredit) < 0. There is no customer-credit /
   * overpayment ledger: a (partly) paid invoice can only be credited up to its still-open
   * amount; to credit more, unallocate (reverse) the payment allocation(s) first.
   */
  private async applyCreditNoteToInvoice(
    tx: ErpTransaction,
    doc: SalesDocumentSelect,
    sourceDoc: SalesDocumentSelect | null,
    requested: ReturnType<typeof qtyMapFromLines>,
  ): Promise<void> {
    if (!sourceDoc || sourceDoc.docType !== 'INVOICE') {
      throw new UnprocessableEntityException(
        'CREDIT_NOTE must reference a POSTED INVOICE via sourceDocumentId',
      );
    }
    if (sourceDoc.partnerId !== doc.partnerId) {
      throw new UnprocessableEntityException(
        'CREDIT_NOTE partner must match the source INVOICE partner',
      );
    }
    if (sourceDoc.currencyCode.toUpperCase() !== doc.currencyCode.toUpperCase()) {
      throw new UnprocessableEntityException(
        `CREDIT_NOTE currency ${doc.currencyCode} must match the source INVOICE currency ${sourceDoc.currencyCode}`,
      );
    }

    const nextCredited = addMoney(sourceDoc.creditedAmount, doc.grandTotal);
    if (toDecimal(nextCredited).gt(sourceDoc.grandTotal)) {
      const creditable = subMoney(sourceDoc.grandTotal, sourceDoc.creditedAmount);
      throw new UnprocessableEntityException(
        `CREDIT_NOTE total ${doc.grandTotal} exceeds the remaining creditable amount ${creditable} of the source INVOICE ${sourceDoc.docNumber}`,
      );
    }
    if (
      !toDecimal(roundRate(sourceDoc.exchangeRate)).equals(
        toDecimal(roundRate(doc.exchangeRate)),
      )
    ) {
      throw new UnprocessableEntityException(
        `CREDIT_NOTE exchangeRate ${doc.exchangeRate} must equal the source INVOICE ${sourceDoc.docNumber} exchangeRate ${sourceDoc.exchangeRate}`,
      );
    }
    const openAfter = subMoney(
      subMoney(sourceDoc.grandTotal, sourceDoc.paidAmount),
      nextCredited,
    );
    if (toDecimal(openAfter).lt(0)) {
      throw new ConflictException(
        `CREDIT_NOTE ${doc.docNumber} cannot be posted: INVOICE ${sourceDoc.docNumber} has payments allocated (paid ${sourceDoc.paidAmount}, already credited ${sourceDoc.creditedAmount}, grand total ${sourceDoc.grandTotal}), so this credit of ${doc.grandTotal} would make its open balance negative. Unallocate (reverse) the payment first, then post the credit note`,
      );
    }

    if (doc.warehouseId) {
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'sales', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'sales', {
          companyId: doc.companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'CREDIT_NOTE',
          warehouseOnly: true,
        }),
        capacityLabel: 'invoiced',
        usedLabel: 'returned',
      });
    }

    await tx
      .update(salesDocuments)
      .set({ creditedAmount: nextCredited, updatedAt: new Date() })
      .where(eq(salesDocuments.id, sourceDoc.id));
  }

  async postDocument(
    ctx: RequestContextData,
    id: string,
    dto: PostSalesDocumentDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const doc = await this.lockDocumentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: doc.companyId,
        branchId: doc.branchId,
        createdByUserId: doc.createdByUserId,
      });
      this.assertDocTypePermission(ctx, doc.docType, 'post');

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        docType: WORKFLOW_DOC_TYPE_MAP[doc.docType],
        docId: doc.id,
        currentStatus: doc.status,
        currentStep: doc.currentWorkflowStep,
        action: 'POST',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: toBaseAmount(doc.grandTotal, doc.exchangeRate),
      });

      const postingDate = dto.postingDate ?? doc.docDate;
      const postedAt = new Date();
      let journalEntryId: string | null = doc.journalEntryId;
      let qrPayload: string | null = doc.qrPayload;

      let sourceDoc: SalesDocumentSelect | null = null;
      if (doc.sourceDocumentId) {
        sourceDoc = await this.lockDocumentForUpdate(
          tx,
          ctx.companyId,
          doc.sourceDocumentId,
        );

        if (sourceDoc.status === 'REVERSED') {
          throw new ConflictException(
            'Cannot post a sales document whose source document has been REVERSED',
          );
        }

        if (
          doc.docType === 'INVOICE' &&
          sourceDoc.docType === 'DELIVERY' &&
          sourceDoc.status !== 'POSTED'
        ) {
          throw new ConflictException(
            'Source DELIVERY document must be POSTED before posting the linked INVOICE',
          );
        }

        if (doc.docType === 'CREDIT_NOTE' && sourceDoc.status !== 'POSTED') {
          throw new ConflictException(
            'Source INVOICE document must be POSTED before posting the linked CREDIT_NOTE',
          );
        }
      }

      if (doc.docType === 'DELIVERY' || doc.docType === 'INVOICE' || doc.docType === 'CREDIT_NOTE') {
        await this.orgService.requireOpenFiscalPeriod(
          tx,
          ctx.companyId,
          postingDate,
        );
      }

      const lines = await tx
        .select()
        .from(salesDocumentLines)
        .where(eq(salesDocumentLines.documentId, doc.id))
        .orderBy(asc(salesDocumentLines.lineNo));

      const [company] = await tx
        .select()
        .from(companies)
        .where(eq(companies.id, ctx.companyId))
        .limit(1);

      if (!company) {
        throw new NotFoundException(`Company '${ctx.companyId}' not found`);
      }

      await this.enforceLineageOnPost(tx, ctx, doc, sourceDoc, lines);

      if (doc.docType === 'DELIVERY') {
        if (!doc.warehouseId) {
          throw new UnprocessableEntityException(
            'DELIVERY document requires a warehouseId before posting',
          );
        }
        await this.warehousesService.getWarehouseOrThrow(
          tx,
          ctx.companyId,
          doc.warehouseId,
        );

        await this.stockLedgerService.preLockBalances(
          tx,
          ctx.companyId,
          lines.map((l) => ({ warehouseId: doc.warehouseId!, itemId: l.itemId })),
        );

        const cogsByAccount = new Map<string, string>();
        const invByAccount = new Map<string, string>();
        let totalCogs = '0.0000';

        for (const line of lines) {
          const entry = await this.stockLedgerService.recordMovement(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            warehouseId: doc.warehouseId,
            itemId: line.itemId,
            uomId: line.uomId,
            voucherType: 'DN',
            voucherId: doc.id,
            voucherNumber: doc.docNumber,
            postingDate,
            qtyDelta: `-${line.qty}`,
            skipServiceItems: true,
            createdByUserId: ctx.userId,
          });

          if (entry && toDecimal(entry.totalCost).gt(0)) {
            const item = await this.masterDataService.getItemOrThrow(
              tx,
              ctx.companyId,
              line.itemId,
            );
            const catAccounts = await this.masterDataService.getCategoryAccounts(
              tx,
              ctx.companyId,
              item.categoryId,
            );
            const cogsAccountId = await this.resolveCompanyAccountId(
              tx,
              ctx.companyId,
              {
                preferredAccountId: catAccounts.cogsAccountId,
                subTypes: ['COGS'],
                fallbackCodes: ['5110'],
                label: 'COGS',
              },
            );
            const inventoryAccountId = await this.resolveCompanyAccountId(
              tx,
              ctx.companyId,
              {
                preferredAccountId: catAccounts.inventoryAccountId,
                subTypes: ['INVENTORY'],
                fallbackCodes: ['1130'],
                label: 'Inventory',
              },
            );

            accumulateAccountAmount(cogsByAccount, cogsAccountId, entry.totalCost);
            accumulateAccountAmount(
              invByAccount,
              inventoryAccountId,
              entry.totalCost,
            );
            totalCogs = addMoney(totalCogs, entry.totalCost);
          }
        }

        if (toDecimal(totalCogs).gt(0)) {
          const jeLines: PostJournalLineInput[] = [];
          for (const [accountId, amount] of cogsByAccount.entries()) {
            jeLines.push({
              accountId,
              description: `COGS for ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: amount,
              credit: '0.0000',
            });
          }
          for (const [accountId, amount] of invByAccount.entries()) {
            jeLines.push({
              accountId,
              description: `Inventory issue for ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: '0.0000',
              credit: amount,
            });
          }

          const je = await this.postingEngineService.postEntry(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            postingDate,
            sourceModule: 'sales',
            sourceDocType: 'DELIVERY_NOTE',
            sourceDocId: doc.id,
            sourceDocNumber: doc.docNumber,
            memo: `Delivery Note ${doc.docNumber}`,
            postedByUserId: ctx.userId,
            correlationId: ctx.correlationId,
            ipAddress: ctx.ipAddress ?? null,
            lines: jeLines,
          });
          journalEntryId = je.id;
        }
      } else if (doc.docType === 'INVOICE' || doc.docType === 'CREDIT_NOTE') {
        const isCreditNote = doc.docType === 'CREDIT_NOTE';

        const partner = await this.masterDataService.getPartnerOrThrow(
          tx,
          ctx.companyId,
          doc.partnerId,
        );

        const shouldAdjustStock =
          Boolean(doc.warehouseId) &&
          (isCreditNote || sourceDoc?.docType !== 'DELIVERY');

        const cogsByAccount = new Map<string, string>();
        const invByAccount = new Map<string, string>();
        let totalStockCost = '0.0000';

        if (shouldAdjustStock && doc.warehouseId) {
          await this.warehousesService.getWarehouseOrThrow(
            tx,
            ctx.companyId,
            doc.warehouseId,
          );
          await this.stockLedgerService.preLockBalances(
            tx,
            ctx.companyId,
            lines.map((l) => ({ warehouseId: doc.warehouseId!, itemId: l.itemId })),
          );

          for (const line of lines) {
            const entry = await this.stockLedgerService.recordMovement(tx, {
              companyId: ctx.companyId,
              branchId: doc.branchId,
              warehouseId: doc.warehouseId,
              itemId: line.itemId,
              uomId: line.uomId,
              voucherType: SEQ_DOC_TYPE_MAP[doc.docType],
              voucherId: doc.id,
              voucherNumber: doc.docNumber,
              postingDate,
              qtyDelta: isCreditNote ? line.qty : `-${line.qty}`,
              skipServiceItems: true,
              createdByUserId: ctx.userId,
            });

            if (entry && toDecimal(entry.totalCost).gt(0)) {
              const item = await this.masterDataService.getItemOrThrow(
                tx,
                ctx.companyId,
                line.itemId,
              );
              const catAccounts =
                await this.masterDataService.getCategoryAccounts(
                  tx,
                  ctx.companyId,
                  item.categoryId,
                );
              const cogsAccountId = await this.resolveCompanyAccountId(
                tx,
                ctx.companyId,
                {
                  preferredAccountId: catAccounts.cogsAccountId,
                  subTypes: ['COGS'],
                  fallbackCodes: ['5110'],
                  label: 'COGS',
                },
              );
              const inventoryAccountId = await this.resolveCompanyAccountId(
                tx,
                ctx.companyId,
                {
                  preferredAccountId: catAccounts.inventoryAccountId,
                  subTypes: ['INVENTORY'],
                  fallbackCodes: ['1130'],
                  label: 'Inventory',
                },
              );
              accumulateAccountAmount(
                cogsByAccount,
                cogsAccountId,
                entry.totalCost,
              );
              accumulateAccountAmount(
                invByAccount,
                inventoryAccountId,
                entry.totalCost,
              );
              totalStockCost = addMoney(totalStockCost, entry.totalCost);
            }
          }
        }

        const arAccountId = await this.resolveCompanyAccountId(
          tx,
          ctx.companyId,
          {
            preferredAccountId: partner.arAccountId,
            subTypes: ['RECEIVABLE'],
            fallbackCodes: ['1120'],
            label: 'Accounts Receivable',
          },
        );

        const revenueByAccount = new Map<string, string>();
        const vatByAccount = new Map<string, string>();

        for (const line of lines) {
          const item = await this.masterDataService.getItemOrThrow(
            tx,
            ctx.companyId,
            line.itemId,
          );
          const catAccounts = await this.masterDataService.getCategoryAccounts(
            tx,
            ctx.companyId,
            item.categoryId,
          );
          const revenueAccountId = await this.resolveCompanyAccountId(
            tx,
            ctx.companyId,
            {
              preferredAccountId: catAccounts.revenueAccountId,
              subTypes: ['SALES_REVENUE', 'SALES'],
              fallbackCodes: ['4110'],
              label: 'Sales Revenue',
            },
          );
          const lineTaxable = subMoney(line.lineTotal, line.taxAmount);
          if (toDecimal(lineTaxable).gt(0)) {
            accumulateAccountAmount(
              revenueByAccount,
              revenueAccountId,
              lineTaxable,
            );
          }

          if (toDecimal(line.taxAmount).gt(0)) {
            let vatPreferredId: string | null = null;
            if (line.taxId) {
              const tax = await this.accountingConfigService.getTaxRateOrThrow(
                tx,
                ctx.companyId,
                line.taxId,
              );
              vatPreferredId = tax.outputAccountId;
            }
            const vatOutputAccountId = await this.resolveCompanyAccountId(
              tx,
              ctx.companyId,
              {
                preferredAccountId: vatPreferredId,
                subTypes: ['VAT_OUTPUT'],
                fallbackCodes: ['2130'],
                label: 'VAT Output',
              },
            );
            accumulateAccountAmount(
              vatByAccount,
              vatOutputAccountId,
              line.taxAmount,
            );
          }
        }

        const jeLines: PostJournalLineInput[] = [];
        if (toDecimal(doc.grandTotal).gt(0)) {
          jeLines.push({
            accountId: arAccountId,
            partnerId: doc.partnerId,
            description: `${doc.docType} ${doc.docNumber}`,
            currencyCode: doc.currencyCode,
            exchangeRate: doc.exchangeRate,
            debit: isCreditNote ? '0.0000' : doc.grandTotal,
            credit: isCreditNote ? doc.grandTotal : '0.0000',
          });
        }

        for (const [accountId, amount] of revenueByAccount.entries()) {
          if (toDecimal(amount).gt(0)) {
            jeLines.push({
              accountId,
              description: `Revenue ${doc.docNumber}`,
              currencyCode: doc.currencyCode,
              exchangeRate: doc.exchangeRate,
              debit: isCreditNote ? amount : '0.0000',
              credit: isCreditNote ? '0.0000' : amount,
            });
          }
        }

        for (const [accountId, amount] of vatByAccount.entries()) {
          if (toDecimal(amount).gt(0)) {
            jeLines.push({
              accountId,
              description: `VAT Output ${doc.docNumber}`,
              currencyCode: doc.currencyCode,
              exchangeRate: doc.exchangeRate,
              debit: isCreditNote ? amount : '0.0000',
              credit: isCreditNote ? '0.0000' : amount,
            });
          }
        }

        if (toDecimal(totalStockCost).gt(0)) {
          for (const [accountId, amount] of cogsByAccount.entries()) {
            jeLines.push({
              accountId,
              description: `COGS ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: isCreditNote ? '0.0000' : amount,
              credit: isCreditNote ? amount : '0.0000',
            });
          }
          for (const [accountId, amount] of invByAccount.entries()) {
            jeLines.push({
              accountId,
              description: `Inventory ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: isCreditNote ? amount : '0.0000',
              credit: isCreditNote ? '0.0000' : amount,
            });
          }
        }

        if (jeLines.length >= 2) {
          let baseDebitTotal = '0.0000';
          let baseCreditTotal = '0.0000';
          for (const jl of jeLines) {
            const jlRate = roundRate(jl.exchangeRate ?? '1.000000');
            if (toDecimal(jl.debit).gt(0)) {
              const baseAmt = convertCurrency({
                amount: roundMoney(jl.debit),
                exchangeRate: jlRate,
              });
              baseDebitTotal = addMoney(baseDebitTotal, baseAmt);
            }
            if (toDecimal(jl.credit).gt(0)) {
              const baseAmt = convertCurrency({
                amount: roundMoney(jl.credit),
                exchangeRate: jlRate,
              });
              baseCreditTotal = addMoney(baseCreditTotal, baseAmt);
            }
          }

          const fxDiff = subMoney(baseDebitTotal, baseCreditTotal);
          if (!toDecimal(fxDiff).isZero()) {
            const needDebit = toDecimal(fxDiff).lt(0);
            const absDiff = roundMoney(toDecimal(fxDiff).abs());
            assertFxPlugWithinBound(absDiff, jeLines.length, doc.docNumber);
            const fxRoundingAccountId = await this.resolveCompanyAccountId(
              tx,
              ctx.companyId,
              {
                subTypes: needDebit
                  ? ['FX_LOSS', 'FX_GAIN', 'SALES_REVENUE', 'SALES']
                  : ['FX_GAIN', 'FX_LOSS', 'SALES_REVENUE', 'SALES'],
                fallbackCodes: needDebit
                  ? ['5220', '5210', '4210', '4110']
                  : ['4210', '5220', '5210', '4110'],
                label: 'FX Rounding Adjustment',
              },
            );
            jeLines.push({
              accountId: fxRoundingAccountId,
              description: `FX rounding adjustment ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: needDebit ? absDiff : '0.0000',
              credit: needDebit ? '0.0000' : absDiff,
            });
          }

          const je = await this.postingEngineService.postEntry(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            postingDate,
            sourceModule: 'sales',
            sourceDocType: WORKFLOW_DOC_TYPE_MAP[doc.docType],
            sourceDocId: doc.id,
            sourceDocNumber: doc.docNumber,
            memo: `${doc.docType} ${doc.docNumber}`,
            postedByUserId: ctx.userId,
            correlationId: ctx.correlationId,
            ipAddress: ctx.ipAddress ?? null,
            lines: jeLines,
          });
          journalEntryId = je.id;
        }

        const sellerName = company.nameAr || company.nameEn;
        const vatNumber = company.taxNumber || '300000000000003';
        qrPayload = encodeZatcaTlvQr({
          sellerName,
          vatNumber,
          timestampIso: postedAt.toISOString(),
          totalWithVat: doc.grandTotal,
          vatTotal: doc.taxTotal,
        });
      }

      const [posted] = await tx
        .update(salesDocuments)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          journalEntryId,
          qrPayload,
          postedByUserId: ctx.userId,
          postedAt,
          updatedAt: postedAt,
        })
        .where(eq(salesDocuments.id, doc.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        actorUserId: ctx.userId,
        entityType: 'sales_document',
        entityId: doc.id,
        action: 'POST',
        beforeData: { status: doc.status },
        afterData: {
          status: wf.nextStatus,
          journalEntryId,
          hasQrPayload: Boolean(qrPayload),
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return (
        posted ?? {
          ...doc,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          journalEntryId,
          qrPayload,
          postedByUserId: ctx.userId,
          postedAt,
        }
      );
    });
  }

  async reverseDocument(
    ctx: RequestContextData,
    id: string,
    dto: ReverseSalesDocumentDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const doc = await this.lockDocumentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: doc.companyId,
        branchId: doc.branchId,
        createdByUserId: doc.createdByUserId,
      });
      this.assertDocTypePermission(ctx, doc.docType, 'reverse');

      if (doc.status === 'REVERSED') {
        throw new ConflictException('Sales document has already been reversed');
      }

      if (toDecimal(doc.paidAmount).gt(0)) {
        throw new ConflictException(
          'Cannot reverse a sales document with allocated payments; reverse linked payment entries first',
        );
      }

      const dependents = await listPostedChildren(tx, 'sales', {
        companyId: ctx.companyId,
        sourceId: doc.id,
        excludeId: doc.id,
      });
      assertNoPostedChildren(
        dependents,
        `Cannot reverse ${doc.docType} ${doc.docNumber} while dependent documents are still POSTED; reverse them first`,
      );

      if (dto.postingDate) {
        assertReversalDateNotBeforeOriginal(
          dto.postingDate,
          await this.resolveOriginalPostingDate(tx, ctx, doc),
        );
      }

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        docType: WORKFLOW_DOC_TYPE_MAP[doc.docType],
        docId: doc.id,
        currentStatus: doc.status,
        currentStep: doc.currentWorkflowStep,
        action: 'REVERSE',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: toBaseAmount(doc.grandTotal, doc.exchangeRate),
        comment: dto.reason,
      });

      if (doc.docType === 'CREDIT_NOTE' && doc.sourceDocumentId) {
        // Under the source INVOICE row lock: give the credited amount back.
        const invoice = await this.lockDocumentForUpdate(
          tx,
          ctx.companyId,
          doc.sourceDocumentId,
        );
        const remaining = subMoney(invoice.creditedAmount, doc.grandTotal);
        await tx
          .update(salesDocuments)
          .set({
            // clamp: CNs posted before credited_amount existed were never counted
            creditedAmount: toDecimal(remaining).lt(0) ? '0.0000' : remaining,
            updatedAt: new Date(),
          })
          .where(eq(salesDocuments.id, invoice.id));
      }

      // Lock order (docs/architecture/03 section 6): document(s) -> fiscal period -> stock
      // balances -> STKR counter (all inside reverseVoucher) -> journal counter LAST. The stock
      // side therefore runs before the journal reversal; a posting flow takes the same order.
      const seqDocType = SEQ_DOC_TYPE_MAP[doc.docType];
      const [existingStock] = await tx
        .select({ id: stockLedgerEntries.id })
        .from(stockLedgerEntries)
        .where(
          and(
            eq(stockLedgerEntries.companyId, ctx.companyId),
            eq(stockLedgerEntries.voucherType, seqDocType),
            eq(stockLedgerEntries.voucherId, doc.id),
            eq(stockLedgerEntries.isReversal, false),
          ),
        )
        .limit(1);

      let journalAdjustmentLines: StockValueJournalLine[] = [];
      if (existingStock) {
        const stockReversal = await this.stockLedgerService.reverseVoucher(tx, {
          companyId: ctx.companyId,
          voucherType: seqDocType,
          voucherId: doc.id,
          actorUserId: ctx.userId,
          postingDate: dto.postingDate,
          reason: dto.reason,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });
        journalAdjustmentLines = stockReversal?.journalAdjustmentLines ?? [];
      }

      let contraEntryId: string | null = null;
      if (doc.journalEntryId) {
        const contra = await this.postingEngineService.reverseEntry(tx, {
          companyId: ctx.companyId,
          entryId: doc.journalEntryId,
          actorUserId: ctx.userId,
          postingDate: dto.postingDate,
          reason: dto.reason,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
          ...(journalAdjustmentLines.length > 0
            ? { extraLines: journalAdjustmentLines }
            : {}),
        });
        contraEntryId = contra.id;
      }

      const [reversed] = await tx
        .update(salesDocuments)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          updatedAt: new Date(),
        })
        .where(eq(salesDocuments.id, doc.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        actorUserId: ctx.userId,
        entityType: 'sales_document',
        entityId: doc.id,
        action: 'REVERSE',
        beforeData: { status: doc.status, journalEntryId: doc.journalEntryId },
        afterData: {
          status: wf.nextStatus,
          contraJournalEntryId: contraEntryId,
          reason: dto.reason ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return (
        reversed ?? {
          ...doc,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
        }
      );
    });
  }

  async renderDocumentPrintHtml(
    ctx: RequestContextData,
    id: string,
    locale: Locale,
  ): Promise<string> {
    const doc = await this.getDocumentById(ctx, id);
    const hasPrintPerm =
      hasPermission(ctx.permissions, CORE_PERMISSIONS.printing.render) ||
      hasPermission(
        ctx.permissions,
        SALES_DOC_PERMISSION_MAP[doc.docType].print,
      );
    if (!hasPrintPerm) {
      throw new ForbiddenException(
        `Missing required permission to print ${doc.docType}`,
      );
    }
    const rendered = await this.printingService.renderSalesDocumentHtml(
      ctx,
      id,
      locale,
    );
    return rendered.html;
  }
}
