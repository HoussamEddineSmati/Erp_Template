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
  purchaseDocumentLines,
  purchaseDocuments,
  sql,
  stockLedgerEntries,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  type DecimalValue,
  type DocumentStatus,
  addMoney,
  calculateDocumentTotals,
  calculateLineAmounts,
  convertCurrency,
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
  revaluationOf,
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
  CreatePurchaseDocumentBodyDto,
  ListPurchaseDocumentsQueryDto,
  PostPurchaseDocumentDto,
  ReversePurchaseDocumentDto,
  UpdatePurchaseDocumentDto,
  WorkflowCommentBodyDto,
} from './purchasing.dto';

export type PurchaseDocType = 'ORDER' | 'RECEIPT' | 'BILL' | 'DEBIT_NOTE';

type PurchaseAction =
  | 'read'
  | 'create'
  | 'update'
  | 'submit'
  | 'approve'
  | 'reject'
  | 'post'
  | 'reverse';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

const ALL_PURCHASE_DOC_TYPES: readonly PurchaseDocType[] = [
  'ORDER',
  'RECEIPT',
  'BILL',
  'DEBIT_NOTE',
];

const SEQ_DOC_TYPE_MAP: Record<PurchaseDocType, string> = {
  ORDER: 'PO',
  RECEIPT: 'GRN',
  BILL: 'BILL',
  DEBIT_NOTE: 'BDN',
};

const WORKFLOW_DOC_TYPE_MAP: Record<PurchaseDocType, string> = {
  ORDER: 'PURCHASE_ORDER',
  RECEIPT: 'GOODS_RECEIPT',
  BILL: 'SUPPLIER_BILL',
  DEBIT_NOTE: 'DEBIT_NOTE',
};

const PURCHASE_DOC_PERMISSION_MAP: Record<
  PurchaseDocType,
  Record<PurchaseAction, string>
> = {
  ORDER: {
    read: CORE_PERMISSIONS.purchasing.orderRead,
    create: CORE_PERMISSIONS.purchasing.orderCreate,
    update: CORE_PERMISSIONS.purchasing.orderCreate,
    submit: CORE_PERMISSIONS.purchasing.orderCreate,
    approve: CORE_PERMISSIONS.purchasing.orderApprove,
    reject: CORE_PERMISSIONS.purchasing.orderApprove,
    post: CORE_PERMISSIONS.purchasing.orderCreate,
    reverse: CORE_PERMISSIONS.purchasing.orderCreate,
  },
  RECEIPT: {
    read: CORE_PERMISSIONS.purchasing.receiptRead,
    create: CORE_PERMISSIONS.purchasing.receiptPost,
    update: CORE_PERMISSIONS.purchasing.receiptPost,
    submit: CORE_PERMISSIONS.purchasing.receiptPost,
    approve: CORE_PERMISSIONS.purchasing.receiptPost,
    reject: CORE_PERMISSIONS.purchasing.receiptPost,
    post: CORE_PERMISSIONS.purchasing.receiptPost,
    reverse: CORE_PERMISSIONS.purchasing.receiptPost,
  },
  BILL: {
    read: CORE_PERMISSIONS.purchasing.billRead,
    create: CORE_PERMISSIONS.purchasing.billCreate,
    update: CORE_PERMISSIONS.purchasing.billCreate,
    submit: CORE_PERMISSIONS.purchasing.billSubmit,
    approve: CORE_PERMISSIONS.purchasing.billApprove,
    reject: CORE_PERMISSIONS.purchasing.billApprove,
    post: CORE_PERMISSIONS.purchasing.billPost,
    reverse: CORE_PERMISSIONS.purchasing.billReverse,
  },
  DEBIT_NOTE: {
    read: CORE_PERMISSIONS.purchasing.billRead,
    create: CORE_PERMISSIONS.purchasing.billCreate,
    update: CORE_PERMISSIONS.purchasing.billCreate,
    submit: CORE_PERMISSIONS.purchasing.billSubmit,
    approve: CORE_PERMISSIONS.purchasing.billApprove,
    reject: CORE_PERMISSIONS.purchasing.billApprove,
    post: CORE_PERMISSIONS.purchasing.billPost,
    reverse: CORE_PERMISSIONS.purchasing.billReverse,
  },
};

interface LockedPurchaseDocumentRow {
  id: string;
  company_id: string;
  branch_id: string;
  doc_type: PurchaseDocType;
  doc_number: string;
  supplier_invoice_no: string | null;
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

type PurchaseDocumentSelect = typeof purchaseDocuments.$inferSelect;
type PurchaseDocumentLineSelect = typeof purchaseDocumentLines.$inferSelect;

interface ComputedPurchaseLine {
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

function mapLockedPurchaseDoc(
  row: LockedPurchaseDocumentRow,
): PurchaseDocumentSelect {
  return {
    id: row.id,
    companyId: row.company_id,
    branchId: row.branch_id,
    docType: row.doc_type,
    docNumber: row.doc_number,
    supplierInvoiceNo: row.supplier_invoice_no,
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
export class PurchasingService {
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
  ) {}

  private assertDocTypePermission(
    ctx: RequestContextData,
    docType: PurchaseDocType,
    action: PurchaseAction,
  ): void {
    const required = PURCHASE_DOC_PERMISSION_MAP[docType][action];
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
  ): Promise<PurchaseDocumentSelect> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_type, doc_number,
                 supplier_invoice_no, source_document_id, partner_id, warehouse_id,
                 doc_date, due_date, status, current_workflow_step,
                 currency_code, exchange_rate, subtotal, discount_amount,
                 tax_total, grand_total, paid_amount, credited_amount,
                 journal_entry_id, reversed_by_document_id, notes,
                 custom_data, created_by_user_id, posted_by_user_id, posted_at,
                 created_at, updated_at
          FROM purchase_documents
          WHERE id = ${id} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedPurchaseDocumentRow>(res)[0];
    if (!locked) {
      throw new NotFoundException('Purchase document not found');
    }
    return mapLockedPurchaseDoc(locked);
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
      requestedBranchId ??
      ctx.activeBranchId ??
      scopedFallbackBranchId ??
      undefined;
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

  private async validatePurchasePartner(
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
      partner.partnerType !== 'SUPPLIER' &&
      partner.partnerType !== 'BOTH'
    ) {
      throw new UnprocessableEntityException(
        `Partner '${partner.code}' (${partner.partnerType}) cannot be used on purchase documents; partnerType must be SUPPLIER or BOTH`,
      );
    }
    return partner;
  }

  private async validateWarehouseIfRequiredOrProvided(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    docType: PurchaseDocType,
    warehouseId: string | null | undefined,
    mode: 'create' | 'update' = 'create',
  ): Promise<string | null> {
    if (docType === 'RECEIPT' && !warehouseId) {
      if (mode === 'create') {
        throw new BadRequestException(
          'warehouseId is required for RECEIPT purchase documents',
        );
      }
      throw new UnprocessableEntityException(
        'warehouseId is required for RECEIPT purchase documents',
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
    docType: PurchaseDocType,
    partnerId: string,
    sourceDocumentId: string | null | undefined,
  ): Promise<PurchaseDocumentSelect | null> {
    if (!sourceDocumentId) {
      return null;
    }
    if (docType === 'ORDER') {
      throw new BadRequestException(
        'ORDER purchase documents cannot reference a sourceDocumentId',
      );
    }

    const [sourceDoc] = await txOrDb
      .select()
      .from(purchaseDocuments)
      .where(
        and(
          eq(purchaseDocuments.id, sourceDocumentId),
          eq(purchaseDocuments.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!sourceDoc) {
      throw new NotFoundException(
        `Source purchase document '${sourceDocumentId}' not found`,
      );
    }

    assertRecordScope(ctx, {
      companyId: sourceDoc.companyId,
      branchId: sourceDoc.branchId,
      createdByUserId: sourceDoc.createdByUserId,
    });

    if (sourceDoc.status === 'REVERSED') {
      throw new ConflictException(
        'Cannot link to a REVERSED source purchase document',
      );
    }

    if (sourceDoc.partnerId !== partnerId) {
      throw new UnprocessableEntityException(
        'sourceDocumentId partner does not match document partnerId',
      );
    }

    const allowedSources: Record<
      Exclude<PurchaseDocType, 'ORDER'>,
      PurchaseDocType[]
    > = {
      RECEIPT: ['ORDER'],
      BILL: ['RECEIPT', 'ORDER'],
      DEBIT_NOTE: ['BILL'],
    };

    if (!allowedSources[docType].includes(sourceDoc.docType)) {
      throw new UnprocessableEntityException(
        `Invalid sourceDocumentId docType '${sourceDoc.docType}' for '${docType}'`,
      );
    }

    if (
      docType === 'BILL' &&
      sourceDoc.docType === 'RECEIPT' &&
      sourceDoc.status !== 'POSTED'
    ) {
      throw new ConflictException(
        'Source RECEIPT document must be POSTED before billing',
      );
    }

    if (docType === 'DEBIT_NOTE' && sourceDoc.status !== 'POSTED') {
      throw new ConflictException(
        'Source BILL document must be POSTED before issuing a DEBIT_NOTE',
      );
    }

    return sourceDoc;
  }

  private assertDebitNoteCurrencyMatchesBill(
    docType: PurchaseDocType,
    sourceDoc: PurchaseDocumentSelect | null,
    currencyCode: string,
  ): void {
    if (
      docType === 'DEBIT_NOTE' &&
      sourceDoc &&
      sourceDoc.currencyCode.toUpperCase() !== currencyCode.toUpperCase()
    ) {
      throw new UnprocessableEntityException(
        `DEBIT_NOTE currency ${currencyCode} must match the source BILL currency ${sourceDoc.currencyCode}`,
      );
    }
  }

  /**
   * A debit note reverses the bill at the bill's own rate (R2 m5): any other rate would leave a
   * permanent FX difference between AP and the debit that clears it. Omitted rates are inherited
   * from the bill; an explicit different rate is a 422.
   */
  private assertDebitNoteRateMatchesBill(
    docType: PurchaseDocType,
    sourceDoc: PurchaseDocumentSelect | null,
    exchangeRate: string,
  ): void {
    if (
      docType === 'DEBIT_NOTE' &&
      sourceDoc &&
      !toDecimal(roundRate(sourceDoc.exchangeRate)).equals(
        toDecimal(roundRate(exchangeRate)),
      )
    ) {
      throw new UnprocessableEntityException(
        `DEBIT_NOTE exchangeRate ${exchangeRate} must equal the source BILL ${sourceDoc.docNumber} exchangeRate ${sourceDoc.exchangeRate}`,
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
    rawLines: CreatePurchaseDocumentBodyDto['lines'],
  ): Promise<{
    computedLines: ComputedPurchaseLine[];
    totals: ReturnType<typeof calculateDocumentTotals>;
  }> {
    const computedLines: ComputedPurchaseLine[] = [];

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
          throw new BadRequestException(`Line ${i + 1}: ${err.message}`);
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

  private async reconcileFxRoundingInTx(
    tx: ErpTransaction,
    companyId: string,
    docNumber: string,
    baseCurrencyCode: string,
    jeLines: PostJournalLineInput[],
  ): Promise<void> {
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
    if (toDecimal(fxDiff).isZero()) {
      return;
    }

    const needDebit = toDecimal(fxDiff).lt(0);
    const absDiff = roundMoney(toDecimal(fxDiff).abs());
    assertFxPlugWithinBound(absDiff, jeLines.length, docNumber);
    const fxRoundingAccountId = await this.resolveCompanyAccountId(
      tx,
      companyId,
      {
        subTypes: needDebit
          ? ['FX_LOSS', 'FX_GAIN', 'EXPENSE', 'OPERATING_EXPENSE']
          : ['FX_GAIN', 'FX_LOSS', 'EXPENSE', 'OPERATING_EXPENSE'],
        fallbackCodes: needDebit
          ? ['5220', '5210', '4210', '5110']
          : ['4210', '5220', '5210', '5110'],
        label: 'FX Rounding Adjustment',
      },
    );

    jeLines.push({
      accountId: fxRoundingAccountId,
      description: `FX rounding adjustment ${docNumber}`,
      currencyCode: baseCurrencyCode,
      exchangeRate: '1.000000',
      debit: needDebit ? absDiff : '0.0000',
      credit: needDebit ? '0.0000' : absDiff,
    });
  }

  async listDocuments(
    ctx: RequestContextData,
    query: ListPurchaseDocumentsQueryDto,
  ) {
    if (query.docType) {
      this.assertDocTypePermission(ctx, query.docType, 'read');
    }

    const allowedDocTypes = query.docType
      ? [query.docType]
      : ALL_PURCHASE_DOC_TYPES.filter((dt) =>
          hasPermission(ctx.permissions, PURCHASE_DOC_PERMISSION_MAP[dt].read),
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
      eq(purchaseDocuments.companyId, ctx.companyId),
      inArray(purchaseDocuments.docType, allowedDocTypes),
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
      conditions.push(inArray(purchaseDocuments.branchId, allowed));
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
      conditions.push(inArray(purchaseDocuments.branchId, allowed));
      conditions.push(eq(purchaseDocuments.createdByUserId, ctx.userId));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(purchaseDocuments.branchId, query.branchId));
    }
    if (query.status) {
      conditions.push(eq(purchaseDocuments.status, query.status));
    }
    if (query.partnerId) {
      conditions.push(eq(purchaseDocuments.partnerId, query.partnerId));
    }

    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) {
      conditions.push(gte(purchaseDocuments.docDate, from));
    }
    if (to) {
      conditions.push(lte(purchaseDocuments.docDate, to));
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      const searchCond = or(
        sql`${purchaseDocuments.docNumber} ILIKE ${pattern}`,
        sql`COALESCE(${purchaseDocuments.supplierInvoiceNo}, '') ILIKE ${pattern}`,
        sql`COALESCE(${purchaseDocuments.notes}, '') ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(purchaseDocuments)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(purchaseDocuments)
      .where(whereClause)
      .orderBy(desc(purchaseDocuments.docDate), desc(purchaseDocuments.createdAt))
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
      .from(purchaseDocuments)
      .where(
        and(
          eq(purchaseDocuments.id, id),
          eq(purchaseDocuments.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new NotFoundException('Purchase document not found');
    }

    assertRecordScope(ctx, {
      companyId: doc.companyId,
      branchId: doc.branchId,
      createdByUserId: doc.createdByUserId,
    });
    this.assertDocTypePermission(ctx, doc.docType, 'read');

    const lines = await this.db
      .select()
      .from(purchaseDocumentLines)
      .where(eq(purchaseDocumentLines.documentId, doc.id))
      .orderBy(asc(purchaseDocumentLines.lineNo));

    return { ...doc, lines };
  }

  async createDocument(
    ctx: RequestContextData,
    dto: CreatePurchaseDocumentBodyDto,
  ) {
    this.assertDocTypePermission(ctx, dto.docType, 'create');

    if (dto.dueDate && dto.dueDate < dto.docDate) {
      throw new BadRequestException('dueDate must be on or after docDate');
    }

    return withTransaction(this.db, async (tx) => {
      const branchId = await this.resolveBranchId(tx, ctx, dto.branchId);
      await this.validatePurchasePartner(tx, ctx.companyId, dto.partnerId);
      const warehouseId = await this.validateWarehouseIfRequiredOrProvided(
        tx,
        ctx,
        dto.docType,
        dto.warehouseId,
        'create',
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
          'purchase_document',
          dto.customData ?? {},
          { allowUnknownKeys: true },
        );

      const { currencyCode, exchangeRate } = await this.resolveCurrencyAndRate(
        tx,
        ctx.companyId,
        dto.docDate,
        dto.currencyCode,
        dto.exchangeRate,
        dto.docType === 'DEBIT_NOTE' && createSourceDoc
          ? createSourceDoc.exchangeRate
          : undefined,
      );

      this.assertDebitNoteCurrencyMatchesBill(
        dto.docType,
        createSourceDoc,
        currencyCode,
      );
      this.assertDebitNoteRateMatchesBill(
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
        .insert(purchaseDocuments)
        .values({
          companyId: ctx.companyId,
          branchId,
          docType: dto.docType,
          docNumber: formattedNumber,
          supplierInvoiceNo: dto.supplierInvoiceNo ?? null,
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
          journalEntryId: null,
          reversedByDocumentId: null,
          notes: dto.notes ?? null,
          customData: validatedCustomData,
          createdByUserId: ctx.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to insert purchase document');
      }

      const insertedLines = await tx
        .insert(purchaseDocumentLines)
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
        entityType: 'purchase_document',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          docType: created.docType,
          docNumber: created.docNumber,
          supplierInvoiceNo: created.supplierInvoiceNo,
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
    dto: UpdatePurchaseDocumentDto,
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
          `Cannot modify purchase document in status '${existing.status}'; only DRAFT documents can be updated`,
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
        await this.validatePurchasePartner(tx, ctx.companyId, nextPartnerId);
      }

      const nextWarehouseId =
        dto.warehouseId !== undefined ? dto.warehouseId : existing.warehouseId;
      await this.validateWarehouseIfRequiredOrProvided(
        tx,
        ctx,
        existing.docType,
        nextWarehouseId,
        'update',
      );

      const nextSourceDocId =
        dto.sourceDocumentId !== undefined
          ? dto.sourceDocumentId
          : existing.sourceDocumentId;
      let updateSourceDoc: PurchaseDocumentSelect | null = null;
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
              'purchase_document',
              dto.customData,
              { allowUnknownKeys: true },
            )
          : existing.customData;

      // A debit note's currency/rate are tied to its bill even when only those fields change
      // (R2 m5): load the bill when the lineage block above did not.
      let rateSourceDoc = updateSourceDoc;
      if (
        !rateSourceDoc &&
        existing.docType === 'DEBIT_NOTE' &&
        nextSourceDocId
      ) {
        [rateSourceDoc = null] = await tx
          .select()
          .from(purchaseDocuments)
          .where(
            and(
              eq(purchaseDocuments.id, nextSourceDocId),
              eq(purchaseDocuments.companyId, ctx.companyId),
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
        existing.docType === 'DEBIT_NOTE' &&
          rateSourceDoc &&
          rateSourceDoc.currencyCode.toUpperCase() === nextCurrencyForRate
          ? rateSourceDoc.exchangeRate
          : dto.currencyCode &&
              dto.currencyCode.toUpperCase() !==
                existing.currencyCode.toUpperCase()
            ? undefined
            : existing.exchangeRate,
      );

      this.assertDebitNoteCurrencyMatchesBill(
        existing.docType,
        rateSourceDoc,
        currencyCode,
      );
      this.assertDebitNoteRateMatchesBill(
        existing.docType,
        rateSourceDoc,
        exchangeRate,
      );

      let subtotal = existing.subtotal;
      let discountAmount = existing.discountAmount;
      let taxTotal = existing.taxTotal;
      let grandTotal = existing.grandTotal;
      let finalLines: PurchaseDocumentLineSelect[];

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
          .delete(purchaseDocumentLines)
          .where(eq(purchaseDocumentLines.documentId, existing.id));

        finalLines = await tx
          .insert(purchaseDocumentLines)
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
          .from(purchaseDocumentLines)
          .where(eq(purchaseDocumentLines.documentId, existing.id))
          .orderBy(asc(purchaseDocumentLines.lineNo));
      }

      assertMoneyWithinRange(
        toBaseAmount(grandTotal, exchangeRate),
        'Document grandTotal in base currency',
      );

      const [updated] = await tx
        .update(purchaseDocuments)
        .set({
          supplierInvoiceNo:
            dto.supplierInvoiceNo !== undefined
              ? dto.supplierInvoiceNo
              : existing.supplierInvoiceNo,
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
        .where(eq(purchaseDocuments.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: existing.branchId,
        actorUserId: ctx.userId,
        entityType: 'purchase_document',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          partnerId: existing.partnerId,
          supplierInvoiceNo: existing.supplierInvoiceNo,
          grandTotal: existing.grandTotal,
          docDate: existing.docDate,
        },
        afterData: {
          partnerId: updated?.partnerId ?? nextPartnerId,
          supplierInvoiceNo:
            updated?.supplierInvoiceNo ??
            (dto.supplierInvoiceNo !== undefined
              ? dto.supplierInvoiceNo
              : existing.supplierInvoiceNo),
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
    doc: PurchaseDocumentSelect,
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
      .update(purchaseDocuments)
      .set({
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
        updatedAt: new Date(),
      })
      .where(eq(purchaseDocuments.id, doc.id))
      .returning();

    await this.auditService.log(tx, {
      companyId: ctx.companyId,
      branchId: doc.branchId,
      actorUserId: ctx.userId,
      entityType: 'purchase_document',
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
    const permissionAction: PurchaseAction =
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
          .from(purchaseDocumentLines)
          .where(eq(purchaseDocumentLines.documentId, doc.id))
          .orderBy(asc(purchaseDocumentLines.lineNo));

        await this.auditService.log(tx, {
          companyId: ctx.companyId,
          branchId: doc.branchId,
          actorUserId: ctx.userId,
          entityType: 'purchase_document',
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
    doc: PurchaseDocumentSelect,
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
    doc: PurchaseDocumentSelect,
    sourceDoc: PurchaseDocumentSelect | null,
    lines: PurchaseDocumentLineSelect[],
  ): Promise<void> {
    const companyId = ctx.companyId;
    const requested = qtyMapFromLines(lines);

    if (doc.docType === 'DEBIT_NOTE') {
      await this.applyDebitNoteToBill(tx, doc, sourceDoc, requested);
      return;
    }

    if (!sourceDoc) {
      return;
    }

    if (doc.docType === 'RECEIPT' && sourceDoc.docType === 'ORDER') {
      // A stock-receiving BILL (warehouse, no GRN) already issued from this ORDER
      // booked the goods into stock.
      assertNoPostedChildren(
        await listPostedChildren(tx, 'purchase', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'BILL',
          warehouseOnly: true,
        }),
        'Cannot post RECEIPT: the source ORDER already has a stock-receiving BILL posted (stock would be received twice)',
      );
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'purchase', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'purchase', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'RECEIPT',
        }),
        capacityLabel: 'ordered',
        usedLabel: 'received',
      });
      return;
    }

    if (doc.docType === 'BILL' && sourceDoc.docType === 'ORDER') {
      if (doc.warehouseId) {
        // A warehouse BILL without a GRN receives stock itself (see
        // shouldAdjustStock); it must not coexist with receipts of the same order.
        assertNoPostedChildren(
          await listPostedChildren(tx, 'purchase', {
            companyId,
            sourceId: sourceDoc.id,
            excludeId: doc.id,
            docType: 'RECEIPT',
          }),
          'Cannot post a stock-receiving BILL on an ORDER that already has POSTED receipts (stock would be received twice); bill the receipt instead or remove the warehouse',
        );
      }
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'purchase', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'purchase', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'BILL',
          viaDocType: 'RECEIPT',
        }),
        capacityLabel: 'ordered',
        usedLabel: 'billed',
      });
      return;
    }

    if (doc.docType === 'BILL' && sourceDoc.docType === 'RECEIPT') {
      // Cumulative billed qty per item must stay within the received qty; this
      // also keeps GRNI (goods received not invoiced) from being over-cleared.
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'purchase', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'purchase', {
          companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'BILL',
        }),
        capacityLabel: 'received',
        usedLabel: 'billed',
      });

      if (sourceDoc.sourceDocumentId) {
        // Order-level cap across all receipts; lock the ORDER so bills raised
        // from different receipts of it serialise.
        const order = await this.lockDocumentForUpdate(
          tx,
          companyId,
          sourceDoc.sourceDocumentId,
        );
        if (order.docType === 'ORDER') {
          assertQtyWithinCapacity({
            requested,
            capacity: await loadLineQtyByItem(tx, 'purchase', order.id),
            used: await sumPostedChildQtyByItem(tx, 'purchase', {
              companyId,
              sourceId: order.id,
              excludeId: doc.id,
              docType: 'BILL',
              viaDocType: 'RECEIPT',
            }),
            capacityLabel: 'ordered',
            usedLabel: 'billed',
          });
        }
      }
    }
  }

  /**
   * DEBIT_NOTE -> BILL: validates the debit against the source bill and
   * increments purchase_documents.credited_amount (open balance =
   * grandTotal - paidAmount - creditedAmount) under the bill row lock.
   *
   * A debit is REFUSED (409) when it would drive the open balance below zero, i.e. when
   * grandTotal - paidAmount - (alreadyDebited + thisDebit) < 0. There is no supplier-credit /
   * overpayment ledger: a (partly) paid bill can only be debited up to its still-open amount;
   * to debit more, unallocate (reverse) the payment allocation(s) first.
   */
  private async applyDebitNoteToBill(
    tx: ErpTransaction,
    doc: PurchaseDocumentSelect,
    sourceDoc: PurchaseDocumentSelect | null,
    requested: ReturnType<typeof qtyMapFromLines>,
  ): Promise<void> {
    if (!sourceDoc || sourceDoc.docType !== 'BILL') {
      throw new UnprocessableEntityException(
        'DEBIT_NOTE must reference a POSTED BILL via sourceDocumentId',
      );
    }
    if (sourceDoc.partnerId !== doc.partnerId) {
      throw new UnprocessableEntityException(
        'DEBIT_NOTE partner must match the source BILL partner',
      );
    }
    if (sourceDoc.currencyCode.toUpperCase() !== doc.currencyCode.toUpperCase()) {
      throw new UnprocessableEntityException(
        `DEBIT_NOTE currency ${doc.currencyCode} must match the source BILL currency ${sourceDoc.currencyCode}`,
      );
    }

    const nextCredited = addMoney(sourceDoc.creditedAmount, doc.grandTotal);
    if (toDecimal(nextCredited).gt(sourceDoc.grandTotal)) {
      const creditable = subMoney(sourceDoc.grandTotal, sourceDoc.creditedAmount);
      throw new UnprocessableEntityException(
        `DEBIT_NOTE total ${doc.grandTotal} exceeds the remaining debitable amount ${creditable} of the source BILL ${sourceDoc.docNumber}`,
      );
    }
    if (
      !toDecimal(roundRate(sourceDoc.exchangeRate)).equals(
        toDecimal(roundRate(doc.exchangeRate)),
      )
    ) {
      throw new UnprocessableEntityException(
        `DEBIT_NOTE exchangeRate ${doc.exchangeRate} must equal the source BILL ${sourceDoc.docNumber} exchangeRate ${sourceDoc.exchangeRate}`,
      );
    }
    const openAfter = subMoney(
      subMoney(sourceDoc.grandTotal, sourceDoc.paidAmount),
      nextCredited,
    );
    if (toDecimal(openAfter).lt(0)) {
      throw new ConflictException(
        `DEBIT_NOTE ${doc.docNumber} cannot be posted: BILL ${sourceDoc.docNumber} has payments allocated (paid ${sourceDoc.paidAmount}, already debited ${sourceDoc.creditedAmount}, grand total ${sourceDoc.grandTotal}), so this debit of ${doc.grandTotal} would make its open balance negative. Unallocate (reverse) the payment first, then post the debit note`,
      );
    }

    if (doc.warehouseId) {
      assertQtyWithinCapacity({
        requested,
        capacity: await loadLineQtyByItem(tx, 'purchase', sourceDoc.id),
        used: await sumPostedChildQtyByItem(tx, 'purchase', {
          companyId: doc.companyId,
          sourceId: sourceDoc.id,
          excludeId: doc.id,
          docType: 'DEBIT_NOTE',
          warehouseOnly: true,
        }),
        capacityLabel: 'billed',
        usedLabel: 'returned',
      });
    }

    await tx
      .update(purchaseDocuments)
      .set({ creditedAmount: nextCredited, updatedAt: new Date() })
      .where(eq(purchaseDocuments.id, sourceDoc.id));
  }

  async postDocument(
    ctx: RequestContextData,
    id: string,
    dto: PostPurchaseDocumentDto,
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

      let sourceDoc: PurchaseDocumentSelect | null = null;
      if (doc.sourceDocumentId) {
        sourceDoc = await this.lockDocumentForUpdate(
          tx,
          ctx.companyId,
          doc.sourceDocumentId,
        );

        if (sourceDoc.status === 'REVERSED') {
          throw new ConflictException(
            'Cannot post a purchase document whose source document has been REVERSED',
          );
        }

        if (
          doc.docType === 'BILL' &&
          sourceDoc.docType === 'RECEIPT' &&
          sourceDoc.status !== 'POSTED'
        ) {
          throw new ConflictException(
            'Source RECEIPT document must be POSTED before posting the linked BILL',
          );
        }

        if (doc.docType === 'DEBIT_NOTE' && sourceDoc.status !== 'POSTED') {
          throw new ConflictException(
            'Source BILL document must be POSTED before posting the linked DEBIT_NOTE',
          );
        }
      }

      if (
        doc.docType === 'RECEIPT' ||
        doc.docType === 'BILL' ||
        doc.docType === 'DEBIT_NOTE'
      ) {
        await this.orgService.requireOpenFiscalPeriod(
          tx,
          ctx.companyId,
          postingDate,
        );
      }

      const lines = await tx
        .select()
        .from(purchaseDocumentLines)
        .where(eq(purchaseDocumentLines.documentId, doc.id))
        .orderBy(asc(purchaseDocumentLines.lineNo));

      const [company] = await tx
        .select()
        .from(companies)
        .where(eq(companies.id, ctx.companyId))
        .limit(1);

      if (!company) {
        throw new NotFoundException(`Company '${ctx.companyId}' not found`);
      }

      await this.enforceLineageOnPost(tx, ctx, doc, sourceDoc, lines);

      if (doc.docType === 'RECEIPT') {
        if (!doc.warehouseId) {
          throw new UnprocessableEntityException(
            'RECEIPT document requires a warehouseId before posting',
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

        const invByAccount = new Map<string, string>();
        // Negative-stock true-up (R2 M4): inventory value moved beyond the receipt's own cost;
        // offset to COGS (signed, positive = inventory up = credit COGS).
        const grnRevalByCogsAccount = new Map<string, string>();
        let totalGrnCost = '0.0000';
        let totalGrnReval = '0.0000';

        for (const line of lines) {
          const lineTaxable = subMoney(line.lineTotal, line.taxAmount);
          const baseLineCost = convertCurrency({
            amount: lineTaxable,
            exchangeRate: doc.exchangeRate,
          });
          const lineUnitCostBase = toDecimal(line.qty).gt(0)
            ? toDecimal(lineTaxable)
                .mul(toDecimal(doc.exchangeRate))
                .div(toDecimal(line.qty))
                .toString()
            : '0.0000';

          const entry = await this.stockLedgerService.recordMovement(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            warehouseId: doc.warehouseId,
            itemId: line.itemId,
            uomId: line.uomId,
            voucherType: 'GRN',
            voucherId: doc.id,
            voucherNumber: doc.docNumber,
            postingDate,
            qtyDelta: line.qty,
            unitCost: lineUnitCostBase,
            exactTotalCost: baseLineCost,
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
              invByAccount,
              inventoryAccountId,
              entry.totalCost,
            );
            totalGrnCost = addMoney(totalGrnCost, entry.totalCost);

            const reval = revaluationOf(entry);
            if (!toDecimal(reval).isZero()) {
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
              grnRevalByCogsAccount.set(
                cogsAccountId,
                addMoney(
                  grnRevalByCogsAccount.get(cogsAccountId) ?? '0.0000',
                  reval,
                ),
              );
              totalGrnReval = addMoney(totalGrnReval, reval);
            }
          }
        }

        if (toDecimal(totalGrnCost).gt(0)) {
          const grniAccountId = await this.resolveCompanyAccountId(
            tx,
            ctx.companyId,
            {
              subTypes: ['GRNI'],
              fallbackCodes: ['2120'],
              label: 'GRNI',
            },
          );

          const jeLines: PostJournalLineInput[] = [];
          for (const [accountId, amount] of invByAccount.entries()) {
            jeLines.push({
              accountId,
              description: `Inventory receipt for ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: amount,
              credit: '0.0000',
            });
          }
          const grniCredit = subMoney(totalGrnCost, totalGrnReval);
          if (toDecimal(grniCredit).gt(0)) {
            jeLines.push({
              accountId: grniAccountId,
              description: `GRNI for ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: '0.0000',
              credit: grniCredit,
            });
          }
          for (const [accountId, reval] of grnRevalByCogsAccount.entries()) {
            const dReval = toDecimal(reval);
            if (dReval.isZero()) {
              continue;
            }
            jeLines.push({
              accountId,
              description: `Negative-stock cost true-up for ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: dReval.lt(0) ? roundMoney(dReval.abs()) : '0.0000',
              credit: dReval.gt(0) ? roundMoney(dReval) : '0.0000',
            });
          }

          const je = await this.postingEngineService.postEntry(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            postingDate,
            sourceModule: 'purchasing',
            sourceDocType: 'GOODS_RECEIPT',
            sourceDocId: doc.id,
            sourceDocNumber: doc.docNumber,
            memo: `Goods Receipt ${doc.docNumber}`,
            postedByUserId: ctx.userId,
            correlationId: ctx.correlationId,
            ipAddress: ctx.ipAddress ?? null,
            lines: jeLines,
          });
          journalEntryId = je.id;
        }
      } else if (doc.docType === 'BILL' || doc.docType === 'DEBIT_NOTE') {
        const isDebitNote = doc.docType === 'DEBIT_NOTE';
        const isGrnMatchedBill =
          !isDebitNote && sourceDoc?.docType === 'RECEIPT';

        const partner = await this.masterDataService.getPartnerOrThrow(
          tx,
          ctx.companyId,
          doc.partnerId,
        );

        const apAccountId = await this.resolveCompanyAccountId(
          tx,
          ctx.companyId,
          {
            preferredAccountId: partner.apAccountId,
            subTypes: ['PAYABLE'],
            fallbackCodes: ['2110'],
            label: 'Accounts Payable',
          },
        );

        const shouldAdjustStock = Boolean(doc.warehouseId) && !isGrnMatchedBill;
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
        }

        const docCurrencyChargeByAccount = new Map<string, string>();
        const grniDocCurrencyLines: Array<{
          accountId: string;
          amount: string;
        }> = [];
        const baseInventoryByAccount = new Map<string, string>();
        const baseVarianceAdjByAccount = new Map<string, string>();
        // Negative-stock true-up (R2 M4) of a stock-receiving BILL, offset to COGS.
        const baseRevalByCogsAccount = new Map<string, string>();
        const vatByAccount = new Map<string, string>();

        let grniAccountId: string | null = null;
        if (isGrnMatchedBill) {
          grniAccountId = await this.resolveCompanyAccountId(
            tx,
            ctx.companyId,
            {
              subTypes: ['GRNI'],
              fallbackCodes: ['2120'],
              label: 'GRNI',
            },
          );
        }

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

          const lineTaxable = subMoney(line.lineTotal, line.taxAmount);
          const baseLineCost = convertCurrency({
            amount: lineTaxable,
            exchangeRate: doc.exchangeRate,
          });

          if (shouldAdjustStock && doc.warehouseId) {
            const lineUnitCostBase = toDecimal(line.qty).gt(0)
              ? toDecimal(lineTaxable)
                  .mul(toDecimal(doc.exchangeRate))
                  .div(toDecimal(line.qty))
                  .toString()
              : '0.0000';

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
              qtyDelta: isDebitNote ? `-${line.qty}` : line.qty,
              ...(isDebitNote
                ? {}
                : {
                    unitCost: lineUnitCostBase,
                    exactTotalCost: baseLineCost,
                  }),
              skipServiceItems: true,
              createdByUserId: ctx.userId,
            });

            if (entry) {
              if (toDecimal(entry.totalCost).gt(0)) {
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
                  baseInventoryByAccount,
                  inventoryAccountId,
                  entry.totalCost,
                );
              }
              const billReval = revaluationOf(entry);
              if (!isDebitNote && !toDecimal(billReval).isZero()) {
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
                baseRevalByCogsAccount.set(
                  cogsAccountId,
                  addMoney(
                    baseRevalByCogsAccount.get(cogsAccountId) ?? '0.0000',
                    billReval,
                  ),
                );
              }
              if (isDebitNote) {
                const variance = subMoney(baseLineCost, entry.totalCost);
                if (!toDecimal(variance).isZero()) {
                  const invAdjAccountId = await this.resolveCompanyAccountId(
                    tx,
                    ctx.companyId,
                    {
                      subTypes: ['INVENTORY_ADJ', 'COGS'],
                      fallbackCodes: ['5120', '5110'],
                      label: 'Inventory Adjustment',
                    },
                  );
                  const prevVar =
                    baseVarianceAdjByAccount.get(invAdjAccountId) ?? '0.0000';
                  baseVarianceAdjByAccount.set(
                    invAdjAccountId,
                    addMoney(prevVar, variance),
                  );
                }
              }
            } else if (toDecimal(lineTaxable).gt(0)) {
              const expenseAccountId = await this.resolveCompanyAccountId(
                tx,
                ctx.companyId,
                {
                  preferredAccountId: catAccounts.cogsAccountId,
                  subTypes: ['EXPENSE', 'OPERATING_EXPENSE'],
                  fallbackCodes: ['5210', '5110'],
                  label: 'Expense',
                },
              );
              accumulateAccountAmount(
                docCurrencyChargeByAccount,
                expenseAccountId,
                lineTaxable,
              );
            }
          } else if (toDecimal(lineTaxable).gt(0)) {
            if (
              isGrnMatchedBill &&
              grniAccountId &&
              item.itemType !== 'SERVICE'
            ) {
              grniDocCurrencyLines.push({
                accountId: grniAccountId,
                amount: lineTaxable,
              });
            } else {
              const expenseAccountId = await this.resolveCompanyAccountId(
                tx,
                ctx.companyId,
                {
                  preferredAccountId: catAccounts.cogsAccountId,
                  subTypes: ['EXPENSE', 'OPERATING_EXPENSE'],
                  fallbackCodes: ['5210', '5110'],
                  label: 'Expense',
                },
              );
              accumulateAccountAmount(
                docCurrencyChargeByAccount,
                expenseAccountId,
                lineTaxable,
              );
            }
          }

          if (toDecimal(line.taxAmount).gt(0)) {
            let vatPreferredId: string | null = null;
            if (line.taxId) {
              const tax = await this.accountingConfigService.getTaxRateOrThrow(
                tx,
                ctx.companyId,
                line.taxId,
              );
              vatPreferredId = tax.inputAccountId;
            }
            const vatInputAccountId = await this.resolveCompanyAccountId(
              tx,
              ctx.companyId,
              {
                preferredAccountId: vatPreferredId,
                subTypes: ['VAT_INPUT'],
                fallbackCodes: ['1140'],
                label: 'VAT Input',
              },
            );
            accumulateAccountAmount(
              vatByAccount,
              vatInputAccountId,
              line.taxAmount,
            );
          }
        }

        const jeLines: PostJournalLineInput[] = [];

        if (toDecimal(doc.grandTotal).gt(0)) {
          jeLines.push({
            accountId: apAccountId,
            partnerId: doc.partnerId,
            description: `${doc.docType} ${doc.docNumber}`,
            currencyCode: doc.currencyCode,
            exchangeRate: doc.exchangeRate,
            debit: isDebitNote ? doc.grandTotal : '0.0000',
            credit: isDebitNote ? '0.0000' : doc.grandTotal,
          });
        }

        for (const grniLine of grniDocCurrencyLines) {
          if (toDecimal(grniLine.amount).gt(0)) {
            jeLines.push({
              accountId: grniLine.accountId,
              description: `GRNI clearing ${doc.docNumber}`,
              currencyCode: doc.currencyCode,
              exchangeRate: doc.exchangeRate,
              debit: grniLine.amount,
              credit: '0.0000',
            });
          }
        }

        for (const [accountId, amount] of docCurrencyChargeByAccount.entries()) {
          if (toDecimal(amount).gt(0)) {
            jeLines.push({
              accountId,
              description: `Purchase ${doc.docNumber}`,
              currencyCode: doc.currencyCode,
              exchangeRate: doc.exchangeRate,
              debit: isDebitNote ? '0.0000' : amount,
              credit: isDebitNote ? amount : '0.0000',
            });
          }
        }

        for (const [accountId, amount] of baseInventoryByAccount.entries()) {
          if (toDecimal(amount).gt(0)) {
            jeLines.push({
              accountId,
              description: `Inventory ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: isDebitNote ? '0.0000' : amount,
              credit: isDebitNote ? amount : '0.0000',
            });
          }
        }

        for (const [accountId, variance] of baseVarianceAdjByAccount.entries()) {
          const dVar = toDecimal(variance);
          if (!dVar.isZero()) {
            const absVar = roundMoney(dVar.abs());
            const isCredit = dVar.gt(0);
            jeLines.push({
              accountId,
              description: `Return cost variance ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: isCredit ? '0.0000' : absVar,
              credit: isCredit ? absVar : '0.0000',
            });
          }
        }

        for (const [accountId, reval] of baseRevalByCogsAccount.entries()) {
          const dReval = toDecimal(reval);
          if (!dReval.isZero()) {
            jeLines.push({
              accountId,
              description: `Negative-stock cost true-up ${doc.docNumber}`,
              currencyCode: company.baseCurrencyCode,
              exchangeRate: '1.000000',
              debit: dReval.lt(0) ? roundMoney(dReval.abs()) : '0.0000',
              credit: dReval.gt(0) ? roundMoney(dReval) : '0.0000',
            });
          }
        }

        for (const [accountId, amount] of vatByAccount.entries()) {
          if (toDecimal(amount).gt(0)) {
            jeLines.push({
              accountId,
              description: `VAT Input ${doc.docNumber}`,
              currencyCode: doc.currencyCode,
              exchangeRate: doc.exchangeRate,
              debit: isDebitNote ? '0.0000' : amount,
              credit: isDebitNote ? amount : '0.0000',
            });
          }
        }

        if (jeLines.length >= 2) {
          await this.reconcileFxRoundingInTx(
            tx,
            ctx.companyId,
            doc.docNumber,
            company.baseCurrencyCode,
            jeLines,
          );

          const je = await this.postingEngineService.postEntry(tx, {
            companyId: ctx.companyId,
            branchId: doc.branchId,
            postingDate,
            sourceModule: 'purchasing',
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
      }

      const [posted] = await tx
        .update(purchaseDocuments)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          journalEntryId,
          postedByUserId: ctx.userId,
          postedAt,
          updatedAt: postedAt,
        })
        .where(eq(purchaseDocuments.id, doc.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        actorUserId: ctx.userId,
        entityType: 'purchase_document',
        entityId: doc.id,
        action: 'POST',
        beforeData: { status: doc.status },
        afterData: {
          status: wf.nextStatus,
          journalEntryId,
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
          postedByUserId: ctx.userId,
          postedAt,
        }
      );
    });
  }

  async reverseDocument(
    ctx: RequestContextData,
    id: string,
    dto: ReversePurchaseDocumentDto,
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
        throw new ConflictException(
          'Purchase document has already been reversed',
        );
      }

      if (toDecimal(doc.paidAmount).gt(0)) {
        throw new ConflictException(
          'Cannot reverse a purchase document with allocated payments; reverse linked payment entries first',
        );
      }

      const dependents = await listPostedChildren(tx, 'purchase', {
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

      if (doc.docType === 'DEBIT_NOTE' && doc.sourceDocumentId) {
        // Under the source BILL row lock: give the credited amount back.
        const bill = await this.lockDocumentForUpdate(
          tx,
          ctx.companyId,
          doc.sourceDocumentId,
        );
        const remaining = subMoney(bill.creditedAmount, doc.grandTotal);
        await tx
          .update(purchaseDocuments)
          .set({
            // clamp: debit notes posted before credited_amount existed were never counted
            creditedAmount: toDecimal(remaining).lt(0) ? '0.0000' : remaining,
            updatedAt: new Date(),
          })
          .where(eq(purchaseDocuments.id, bill.id));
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
        .update(purchaseDocuments)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          updatedAt: new Date(),
        })
        .where(eq(purchaseDocuments.id, doc.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: doc.branchId,
        actorUserId: ctx.userId,
        entityType: 'purchase_document',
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
}
