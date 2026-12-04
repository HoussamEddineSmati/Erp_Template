import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  accounts,
  and,
  asc,
  bankCashAccounts,
  branches,
  companies,
  currencies,
  desc,
  eq,
  gte,
  inArray,
  lte,
  ne,
  or,
  paymentAllocations,
  paymentEntries,
  purchaseDocuments,
  salesDocuments,
  sql,
} from '@erp/database';
import {
  type DocumentStatus,
  addMoney,
  convertCurrency,
  roundMoney,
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
import { MasterDataService } from '../master-data/master-data.service';
import type {
  CreateBankCashAccountBodyDto,
  CreatePaymentEntryBodyDto,
  ListBankCashAccountsQueryDto,
  ListPaymentsQueryDto,
  PostPaymentEntryDto,
  ReversePaymentEntryDto,
  UpdateBankCashAccountDto,
  UpdatePaymentEntryDto,
  WorkflowCommentBodyDto,
} from './treasury.dto';

export type PaymentType = 'RECEIPT' | 'PAYMENT';
export type PaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'CARD';
export type PaymentTargetType = 'SALES_INVOICE' | 'SUPPLIER_BILL';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

type PaymentEntrySelect = typeof paymentEntries.$inferSelect;
type PaymentAllocationSelect = typeof paymentAllocations.$inferSelect;

interface LockedPaymentEntryRow {
  id: string;
  company_id: string;
  branch_id: string;
  doc_number: string;
  payment_type: PaymentType;
  partner_id: string;
  bank_cash_account_id: string;
  payment_date: string;
  payment_method: PaymentMethod;
  reference_no: string | null;
  currency_code: string;
  exchange_rate: string;
  amount: string;
  base_amount: string;
  status: DocumentStatus;
  current_workflow_step: number;
  journal_entry_id: string | null;
  reversed_by_payment_id: string | null;
  memo: string | null;
  custom_data: Record<string, unknown>;
  created_by_user_id: string;
  posted_by_user_id: string | null;
  posted_at: Date | null;
  created_at?: Date;
  updated_at?: Date;
}

interface LockedTargetCommercialRow {
  id: string;
  company_id: string;
  branch_id: string;
  doc_type: string;
  doc_number: string;
  partner_id: string;
  currency_code: string;
  status: DocumentStatus;
  grand_total: string;
  paid_amount: string;
  credited_amount?: string | null;
  exchange_rate?: string | null;
  created_by_user_id: string;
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

function mapLockedPaymentEntry(row: LockedPaymentEntryRow): PaymentEntrySelect {
  return {
    id: row.id,
    companyId: row.company_id,
    branchId: row.branch_id,
    docNumber: row.doc_number,
    paymentType: row.payment_type,
    partnerId: row.partner_id,
    bankCashAccountId: row.bank_cash_account_id,
    paymentDate: row.payment_date,
    paymentMethod: row.payment_method,
    referenceNo: row.reference_no,
    currencyCode: row.currency_code,
    exchangeRate: row.exchange_rate,
    amount: row.amount,
    baseAmount: row.base_amount,
    status: row.status,
    currentWorkflowStep: row.current_workflow_step,
    journalEntryId: row.journal_entry_id,
    reversedByPaymentId: row.reversed_by_payment_id,
    memo: row.memo,
    customData: row.custom_data ?? {},
    createdByUserId: row.created_by_user_id,
    postedByUserId: row.posted_by_user_id,
    postedAt: row.posted_at,
    createdAt: row.created_at ?? row.posted_at ?? new Date(),
    updatedAt: row.updated_at ?? new Date(),
  };
}

function sortAllocationsDeterministically<
  T extends { targetType: PaymentTargetType; targetId: string },
>(allocations: readonly T[]): T[] {
  return [...allocations].sort(
    (a, b) =>
      a.targetType.localeCompare(b.targetType) ||
      a.targetId.localeCompare(b.targetId),
  );
}

/** numeric(19,4) holds < 1e15; larger amounts must be a 422, never a database overflow (R2 m2). */
const MAX_LEDGER_AMOUNT = toDecimal('999999999999999.9999');

function assertWithinLedgerRange(label: string, value: string): void {
  if (toDecimal(value).abs().gt(MAX_LEDGER_AMOUNT)) {
    throw new UnprocessableEntityException(
      `${label} exceeds the maximum supported value (< 1,000,000,000,000,000)`,
    );
  }
}

/** Open balance of a commercial document: grandTotal - paidAmount - creditedAmount. */
function openBalanceOf(doc: {
  grandTotal: string;
  paidAmount: string;
  creditedAmount?: string | null;
}): string {
  return subMoney(
    subMoney(doc.grandTotal, doc.paidAmount),
    doc.creditedAmount ?? '0.0000',
  );
}

@Injectable()
export class TreasuryService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly masterDataService: MasterDataService,
    private readonly accountingConfigService: AccountingConfigService,
    private readonly postingEngineService: PostingEngineService,
    private readonly orgService: OrgService,
    private readonly sequenceService: SequenceService,
    private readonly workflowService: WorkflowService,
    private readonly customFieldsService: CustomFieldsService,
    private readonly auditService: AuditService,
  ) {}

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

  private async validateBankGlAccount(
    txOrDb: DbExecutor,
    companyId: string,
    glAccountId: string,
  ) {
    const [glAccount] = await txOrDb
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.id, glAccountId), eq(accounts.companyId, companyId)),
      )
      .limit(1);

    if (!glAccount) {
      throw new NotFoundException(
        `GL account '${glAccountId}' not found in active company`,
      );
    }
    if (!glAccount.isActive) {
      throw new UnprocessableEntityException(
        `GL account '${glAccount.code}' is inactive`,
      );
    }
    if (glAccount.isGroup) {
      throw new UnprocessableEntityException(
        `GL account '${glAccount.code}' is a group account; bank/cash accounts must link to a leaf account`,
      );
    }
    if (glAccount.accountType !== 'ASSET') {
      throw new UnprocessableEntityException(
        `GL account '${glAccount.code}' (${glAccount.accountType}) must be an ASSET account`,
      );
    }
    if (glAccount.requiresPartner) {
      throw new UnprocessableEntityException(
        `GL account '${glAccount.code}' requires a partner and cannot be used as a bank/cash account`,
      );
    }
    return glAccount;
  }

  private async validateActiveCurrency(
    txOrDb: DbExecutor,
    currencyCode: string,
  ): Promise<string> {
    const normalized = currencyCode.trim().toUpperCase();
    const [curr] = await txOrDb
      .select()
      .from(currencies)
      .where(eq(currencies.code, normalized))
      .limit(1);

    if (!curr) {
      throw new NotFoundException(`Currency '${normalized}' not found`);
    }
    if (!curr.isActive) {
      throw new UnprocessableEntityException(
        `Currency '${normalized}' is inactive`,
      );
    }
    return curr.code;
  }

  private async resolveCompanyAndCurrency(
    txOrDb: DbExecutor,
    companyId: string,
    requestedCurrencyCode?: string,
  ): Promise<{
    company: typeof companies.$inferSelect;
    currencyCode: string;
  }> {
    const [company] = await txOrDb
      .select()
      .from(companies)
      .where(eq(companies.id, companyId))
      .limit(1);

    if (!company) {
      throw new NotFoundException(`Company '${companyId}' not found`);
    }

    const currencyCode = await this.validateActiveCurrency(
      txOrDb,
      requestedCurrencyCode ?? company.baseCurrencyCode,
    );

    return { company, currencyCode };
  }

  private async resolveCurrencyAndRate(
    txOrDb: DbExecutor,
    companyId: string,
    paymentDate: string,
    requestedCurrencyCode?: string,
    requestedExchangeRate?: string,
  ): Promise<{
    company: typeof companies.$inferSelect;
    currencyCode: string;
    exchangeRate: string;
  }> {
    const { company, currencyCode } = await this.resolveCompanyAndCurrency(
      txOrDb,
      companyId,
      requestedCurrencyCode,
    );

    const isBaseCurrency =
      currencyCode === company.baseCurrencyCode.toUpperCase();

    let exchangeRate: string;
    if (isBaseCurrency) {
      // The rate of the base currency against itself is 1 by definition. Accepting anything else
      // would let baseAmount (which drives the approval workflow thresholds and the GL) be
      // forged independently of the money actually received/paid (R2 B1).
      if (
        requestedExchangeRate !== undefined &&
        !toDecimal(requestedExchangeRate).eq(1)
      ) {
        throw new UnprocessableEntityException(
          `Payments in the base currency (${currencyCode}) must use exchangeRate 1.000000`,
        );
      }
      exchangeRate = '1.000000';
    } else if (requestedExchangeRate !== undefined) {
      const dRate = toDecimal(requestedExchangeRate);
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
        paymentDate,
      );
    }

    return { company, currencyCode, exchangeRate };
  }

  private async validatePaymentPartner(
    txOrDb: DbExecutor,
    companyId: string,
    paymentType: PaymentType,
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
      paymentType === 'RECEIPT' &&
      partner.partnerType !== 'CUSTOMER' &&
      partner.partnerType !== 'BOTH'
    ) {
      throw new UnprocessableEntityException(
        `Partner '${partner.code}' (${partner.partnerType}) cannot be used on RECEIPT payments; partnerType must be CUSTOMER or BOTH`,
      );
    }
    if (
      paymentType === 'PAYMENT' &&
      partner.partnerType !== 'SUPPLIER' &&
      partner.partnerType !== 'BOTH'
    ) {
      throw new UnprocessableEntityException(
        `Partner '${partner.code}' (${partner.partnerType}) cannot be used on PAYMENT entries; partnerType must be SUPPLIER or BOTH`,
      );
    }
    return partner;
  }

  private async validateBankCashAccountRef(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    bankCashAccountId: string,
  ) {
    const [account] = await txOrDb
      .select()
      .from(bankCashAccounts)
      .where(
        and(
          eq(bankCashAccounts.id, bankCashAccountId),
          eq(bankCashAccounts.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!account) {
      throw new NotFoundException(
        `Bank/Cash account '${bankCashAccountId}' not found`,
      );
    }
    assertBranchAccess(ctx, account.branchId);
    if (!account.isActive) {
      throw new UnprocessableEntityException(
        `Bank/Cash account '${account.code}' is inactive`,
      );
    }
    return account;
  }

  private async loadBankCashAccountRow(
    txOrDb: DbExecutor,
    companyId: string,
    bankCashAccountId: string,
  ) {
    const [account] = await txOrDb
      .select()
      .from(bankCashAccounts)
      .where(
        and(
          eq(bankCashAccounts.id, bankCashAccountId),
          eq(bankCashAccounts.companyId, companyId),
        ),
      )
      .limit(1);
    if (!account) {
      throw new NotFoundException(
        `Bank/Cash account '${bankCashAccountId}' not found`,
      );
    }
    return account;
  }

  private assertCurrencyMatchesBankAccount(
    account: { code: string; currencyCode: string },
    paymentCurrencyCode: string,
  ): void {
    if (
      account.currencyCode.toUpperCase() !== paymentCurrencyCode.toUpperCase()
    ) {
      throw new UnprocessableEntityException(
        `Payment currency (${paymentCurrencyCode}) must equal the currency of bank/cash account '${account.code}' (${account.currencyCode})`,
      );
    }
  }

  private async validateAllocationsDraft(
    txOrDb: DbExecutor,
    ctx: RequestContextData,
    params: {
      paymentType: PaymentType;
      partnerId: string;
      currencyCode: string;
      amount: string;
      allocations: ReadonlyArray<{
        targetType: PaymentTargetType;
        targetId: string;
        allocatedAmount: string;
      }>;
    },
  ): Promise<
    Array<{
      targetType: PaymentTargetType;
      targetId: string;
      allocatedAmount: string;
    }>
  > {
    if (params.allocations.length === 0) {
      return [];
    }

    const seen = new Set<string>();
    let totalAllocated = '0.0000';
    const normalized: Array<{
      targetType: PaymentTargetType;
      targetId: string;
      allocatedAmount: string;
    }> = [];

    for (const alloc of params.allocations) {
      const key = `${alloc.targetType}:${alloc.targetId}`;
      if (seen.has(key)) {
        throw new BadRequestException(
          `Duplicate allocation target '${alloc.targetType}:${alloc.targetId}'`,
        );
      }
      seen.add(key);

      const allocAmount = roundMoney(alloc.allocatedAmount);
      if (toDecimal(allocAmount).lte(0)) {
        throw new BadRequestException(
          'Allocated amount must be greater than zero',
        );
      }
      totalAllocated = addMoney(totalAllocated, allocAmount);

      if (
        params.paymentType === 'RECEIPT' &&
        alloc.targetType !== 'SALES_INVOICE'
      ) {
        throw new UnprocessableEntityException(
          `RECEIPT payments can only allocate to SALES_INVOICE targets, not '${alloc.targetType}'`,
        );
      }
      if (
        params.paymentType === 'PAYMENT' &&
        alloc.targetType !== 'SUPPLIER_BILL'
      ) {
        throw new UnprocessableEntityException(
          `PAYMENT entries can only allocate to SUPPLIER_BILL targets, not '${alloc.targetType}'`,
        );
      }

      if (alloc.targetType === 'SALES_INVOICE') {
        const [target] = await txOrDb
          .select()
          .from(salesDocuments)
          .where(
            and(
              eq(salesDocuments.id, alloc.targetId),
              eq(salesDocuments.companyId, ctx.companyId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new NotFoundException(
            `Target sales invoice '${alloc.targetId}' not found`,
          );
        }
        assertRecordScope(ctx, {
          companyId: target.companyId,
          branchId: target.branchId,
          createdByUserId: target.createdByUserId,
        });
        if (target.docType !== 'INVOICE') {
          throw new UnprocessableEntityException(
            `Target sales document '${target.docNumber}' has docType '${target.docType}'; expected INVOICE`,
          );
        }
        if (target.status !== 'POSTED') {
          throw new ConflictException(
            `Target sales invoice '${target.docNumber}' must be POSTED (current status: ${target.status})`,
          );
        }
        if (target.partnerId !== params.partnerId) {
          throw new UnprocessableEntityException(
            `Target sales invoice '${target.docNumber}' belongs to a different partner`,
          );
        }
        if (target.currencyCode.toUpperCase() !== params.currencyCode) {
          throw new UnprocessableEntityException(
            `Target sales invoice '${target.docNumber}' currency (${target.currencyCode}) does not match payment currency (${params.currencyCode})`,
          );
        }
        const openBalance = openBalanceOf(target);
        if (toDecimal(allocAmount).gt(toDecimal(openBalance))) {
          throw new ConflictException(
            `Allocated amount ${allocAmount} exceeds open balance ${openBalance} on sales invoice '${target.docNumber}'`,
          );
        }
      } else {
        const [target] = await txOrDb
          .select()
          .from(purchaseDocuments)
          .where(
            and(
              eq(purchaseDocuments.id, alloc.targetId),
              eq(purchaseDocuments.companyId, ctx.companyId),
            ),
          )
          .limit(1);

        if (!target) {
          throw new NotFoundException(
            `Target supplier bill '${alloc.targetId}' not found`,
          );
        }
        assertRecordScope(ctx, {
          companyId: target.companyId,
          branchId: target.branchId,
          createdByUserId: target.createdByUserId,
        });
        if (target.docType !== 'BILL') {
          throw new UnprocessableEntityException(
            `Target purchase document '${target.docNumber}' has docType '${target.docType}'; expected BILL`,
          );
        }
        if (target.status !== 'POSTED') {
          throw new ConflictException(
            `Target supplier bill '${target.docNumber}' must be POSTED (current status: ${target.status})`,
          );
        }
        if (target.partnerId !== params.partnerId) {
          throw new UnprocessableEntityException(
            `Target supplier bill '${target.docNumber}' belongs to a different partner`,
          );
        }
        if (target.currencyCode.toUpperCase() !== params.currencyCode) {
          throw new UnprocessableEntityException(
            `Target supplier bill '${target.docNumber}' currency (${target.currencyCode}) does not match payment currency (${params.currencyCode})`,
          );
        }
        const openBalance = openBalanceOf(target);
        if (toDecimal(allocAmount).gt(toDecimal(openBalance))) {
          throw new ConflictException(
            `Allocated amount ${allocAmount} exceeds open balance ${openBalance} on supplier bill '${target.docNumber}'`,
          );
        }
      }

      normalized.push({
        targetType: alloc.targetType,
        targetId: alloc.targetId,
        allocatedAmount: allocAmount,
      });
    }

    if (toDecimal(totalAllocated).gt(toDecimal(params.amount))) {
      throw new BadRequestException(
        `Total allocated amount (${totalAllocated}) cannot exceed payment amount (${params.amount})`,
      );
    }

    return normalized;
  }

  private async lockPaymentForUpdate(
    tx: ErpTransaction,
    companyId: string,
    id: string,
  ): Promise<PaymentEntrySelect> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_number, payment_type,
                 partner_id, bank_cash_account_id, payment_date,
                 payment_method, reference_no, currency_code, exchange_rate,
                 amount, base_amount, status, current_workflow_step,
                 journal_entry_id, reversed_by_payment_id, memo, custom_data,
                 created_by_user_id, posted_by_user_id, posted_at,
                 created_at, updated_at
          FROM payment_entries
          WHERE id = ${id} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedPaymentEntryRow>(res)[0];
    if (!locked) {
      throw new NotFoundException('Payment entry not found');
    }
    return mapLockedPaymentEntry(locked);
  }

  private async lockSalesTargetForUpdate(
    tx: ErpTransaction,
    companyId: string,
    targetId: string,
  ): Promise<LockedTargetCommercialRow> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_type, doc_number,
                 partner_id, currency_code, status, grand_total, paid_amount,
                 credited_amount, exchange_rate, created_by_user_id
          FROM sales_documents
          WHERE id = ${targetId} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedTargetCommercialRow>(res)[0];
    if (!locked) {
      throw new NotFoundException(
        `Target sales invoice '${targetId}' not found`,
      );
    }
    return locked;
  }

  private async lockPurchaseTargetForUpdate(
    tx: ErpTransaction,
    companyId: string,
    targetId: string,
  ): Promise<LockedTargetCommercialRow> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_type, doc_number,
                 partner_id, currency_code, status, grand_total, paid_amount,
                 credited_amount, exchange_rate, created_by_user_id
          FROM purchase_documents
          WHERE id = ${targetId} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedTargetCommercialRow>(res)[0];
    if (!locked) {
      throw new NotFoundException(
        `Target supplier bill '${targetId}' not found`,
      );
    }
    return locked;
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
    label = 'FX rounding adjustment',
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
    const fxRoundingAccountId = await this.resolveCompanyAccountId(
      tx,
      companyId,
      {
        subTypes: needDebit
          ? ['FX_LOSS', 'FX_GAIN', 'EXPENSE', 'OPERATING_EXPENSE']
          : ['FX_GAIN', 'FX_LOSS', 'REVENUE', 'SALES_REVENUE'],
        fallbackCodes: needDebit
          ? ['5220', '5210', '4210', '5110']
          : ['4210', '5220', '5210', '4110'],
        label: 'FX Rounding Adjustment',
      },
    );

    jeLines.push({
      accountId: fxRoundingAccountId,
      description: `${label} ${docNumber}`,
      currencyCode: baseCurrencyCode,
      exchangeRate: '1.000000',
      debit: needDebit ? absDiff : '0.0000',
      credit: needDebit ? '0.0000' : absDiff,
    });
  }

  private async fetchAllocations(
    txOrDb: DbExecutor,
    paymentEntryId: string,
  ): Promise<PaymentAllocationSelect[]> {
    return txOrDb
      .select()
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentEntryId, paymentEntryId))
      .orderBy(asc(paymentAllocations.targetType), asc(paymentAllocations.targetId));
  }

  // ---------------------------------------------------------------------------
  // Bank & Cash Accounts
  // ---------------------------------------------------------------------------

  async listBankCashAccounts(
    ctx: RequestContextData,
    query: ListBankCashAccountsQueryDto,
  ) {
    const conditions: SqlCondition[] = [
      eq(bankCashAccounts.companyId, ctx.companyId),
    ];

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          items: [],
          total: 0,
          page: query.page,
          pageSize: query.pageSize,
        };
      }
      conditions.push(inArray(bankCashAccounts.branchId, allowed));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(bankCashAccounts.branchId, query.branchId));
    }
    if (query.accountType) {
      conditions.push(eq(bankCashAccounts.accountType, query.accountType));
    }
    if (!query.includeInactive) {
      conditions.push(eq(bankCashAccounts.isActive, true));
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      const searchCond = or(
        sql`${bankCashAccounts.code} ILIKE ${pattern}`,
        sql`${bankCashAccounts.nameEn} ILIKE ${pattern}`,
        sql`${bankCashAccounts.nameAr} ILIKE ${pattern}`,
        sql`COALESCE(${bankCashAccounts.bankName}, '') ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(bankCashAccounts)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(bankCashAccounts)
      .where(whereClause)
      .orderBy(asc(bankCashAccounts.code))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: countRow?.count ?? rows.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getBankCashAccountById(ctx: RequestContextData, id: string) {
    const [account] = await this.db
      .select()
      .from(bankCashAccounts)
      .where(
        and(
          eq(bankCashAccounts.id, id),
          eq(bankCashAccounts.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!account) {
      throw new NotFoundException('Bank/Cash account not found');
    }
    assertBranchAccess(ctx, account.branchId);
    return account;
  }

  async createBankCashAccount(
    ctx: RequestContextData,
    dto: CreateBankCashAccountBodyDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const branchId = await this.resolveBranchId(tx, ctx, dto.branchId);

      const [existing] = await tx
        .select({ id: bankCashAccounts.id })
        .from(bankCashAccounts)
        .where(
          and(
            eq(bankCashAccounts.companyId, ctx.companyId),
            eq(bankCashAccounts.code, dto.code),
          ),
        )
        .limit(1);

      if (existing) {
        throw new ConflictException(
          `Bank/Cash account code '${dto.code}' already exists in active company`,
        );
      }

      await this.validateBankGlAccount(tx, ctx.companyId, dto.glAccountId);

      const { currencyCode } = await this.resolveCompanyAndCurrency(
        tx,
        ctx.companyId,
        dto.currencyCode,
      );

      const [created] = await tx
        .insert(bankCashAccounts)
        .values({
          companyId: ctx.companyId,
          branchId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          accountType: dto.accountType,
          glAccountId: dto.glAccountId,
          currencyCode,
          bankName: dto.bankName ?? null,
          iban: dto.iban ?? null,
          isActive: true,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create bank/cash account');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId,
        actorUserId: ctx.userId,
        entityType: 'bank_cash_account',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          accountType: created.accountType,
          glAccountId: created.glAccountId,
          currencyCode: created.currencyCode,
          isActive: created.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateBankCashAccount(
    ctx: RequestContextData,
    id: string,
    dto: UpdateBankCashAccountDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const [existing] = await tx
        .select()
        .from(bankCashAccounts)
        .where(
          and(
            eq(bankCashAccounts.id, id),
            eq(bankCashAccounts.companyId, ctx.companyId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new NotFoundException('Bank/Cash account not found');
      }
      assertBranchAccess(ctx, existing.branchId);

      if (dto.code !== undefined && dto.code !== existing.code) {
        const [dup] = await tx
          .select({ id: bankCashAccounts.id })
          .from(bankCashAccounts)
          .where(
            and(
              eq(bankCashAccounts.companyId, ctx.companyId),
              eq(bankCashAccounts.code, dto.code),
              ne(bankCashAccounts.id, existing.id),
            ),
          )
          .limit(1);

        if (dup) {
          throw new ConflictException(
            `Bank/Cash account code '${dto.code}' already exists in active company`,
          );
        }
      }

      if (dto.glAccountId !== undefined) {
        await this.validateBankGlAccount(tx, ctx.companyId, dto.glAccountId);
      }

      const nextCurrencyCode =
        dto.currencyCode !== undefined
          ? await this.validateActiveCurrency(tx, dto.currencyCode)
          : existing.currencyCode;

      const [updated] = await tx
        .update(bankCashAccounts)
        .set({
          code: dto.code ?? existing.code,
          nameEn: dto.nameEn ?? existing.nameEn,
          nameAr: dto.nameAr ?? existing.nameAr,
          accountType: dto.accountType ?? existing.accountType,
          glAccountId: dto.glAccountId ?? existing.glAccountId,
          currencyCode: nextCurrencyCode,
          bankName:
            dto.bankName !== undefined ? dto.bankName : existing.bankName,
          iban: dto.iban !== undefined ? dto.iban : existing.iban,
          isActive: dto.isActive ?? existing.isActive,
          updatedAt: new Date(),
        })
        .where(eq(bankCashAccounts.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: existing.branchId,
        actorUserId: ctx.userId,
        entityType: 'bank_cash_account',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          code: existing.code,
          glAccountId: existing.glAccountId,
          currencyCode: existing.currencyCode,
          isActive: existing.isActive,
        },
        afterData: {
          code: updated?.code ?? dto.code ?? existing.code,
          glAccountId:
            updated?.glAccountId ?? dto.glAccountId ?? existing.glAccountId,
          currencyCode: updated?.currencyCode ?? nextCurrencyCode,
          isActive: updated?.isActive ?? dto.isActive ?? existing.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated ?? existing;
    });
  }

  // ---------------------------------------------------------------------------
  // Payment Entries
  // ---------------------------------------------------------------------------

  async listPayments(ctx: RequestContextData, query: ListPaymentsQueryDto) {
    const conditions: SqlCondition[] = [
      eq(paymentEntries.companyId, ctx.companyId),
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
      conditions.push(inArray(paymentEntries.branchId, allowed));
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
      conditions.push(inArray(paymentEntries.branchId, allowed));
      conditions.push(eq(paymentEntries.createdByUserId, ctx.userId));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(paymentEntries.branchId, query.branchId));
    }
    if (query.paymentType) {
      conditions.push(eq(paymentEntries.paymentType, query.paymentType));
    }
    if (query.status) {
      conditions.push(eq(paymentEntries.status, query.status));
    }
    if (query.partnerId) {
      conditions.push(eq(paymentEntries.partnerId, query.partnerId));
    }
    if (query.bankCashAccountId) {
      conditions.push(
        eq(paymentEntries.bankCashAccountId, query.bankCashAccountId),
      );
    }

    const from = query.fromDate ?? query.from;
    const to = query.toDate ?? query.to;
    if (from) {
      conditions.push(gte(paymentEntries.paymentDate, from));
    }
    if (to) {
      conditions.push(lte(paymentEntries.paymentDate, to));
    }
    if (query.search) {
      const pattern = `%${query.search}%`;
      const searchCond = or(
        sql`${paymentEntries.docNumber} ILIKE ${pattern}`,
        sql`COALESCE(${paymentEntries.referenceNo}, '') ILIKE ${pattern}`,
        sql`COALESCE(${paymentEntries.memo}, '') ILIKE ${pattern}`,
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(paymentEntries)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(paymentEntries)
      .where(whereClause)
      .orderBy(desc(paymentEntries.paymentDate), desc(paymentEntries.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: countRow?.count ?? rows.length,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getPaymentById(ctx: RequestContextData, id: string) {
    const [payment] = await this.db
      .select()
      .from(paymentEntries)
      .where(
        and(
          eq(paymentEntries.id, id),
          eq(paymentEntries.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!payment) {
      throw new NotFoundException('Payment entry not found');
    }

    assertRecordScope(ctx, {
      companyId: payment.companyId,
      branchId: payment.branchId,
      createdByUserId: payment.createdByUserId,
    });

    const allocations = await this.fetchAllocations(this.db, payment.id);
    return { ...payment, allocations };
  }

  async createPayment(
    ctx: RequestContextData,
    dto: CreatePaymentEntryBodyDto,
  ) {
    const amount = roundMoney(dto.amount);
    if (toDecimal(amount).lte(0)) {
      throw new BadRequestException('Payment amount must be greater than zero');
    }
    assertWithinLedgerRange('Payment amount', amount);

    return withTransaction(this.db, async (tx) => {
      const branchId = await this.resolveBranchId(tx, ctx, dto.branchId);

      const bankAccount = await this.validateBankCashAccountRef(
        tx,
        ctx,
        dto.bankCashAccountId,
      );
      await this.validatePaymentPartner(
        tx,
        ctx.companyId,
        dto.paymentType,
        dto.partnerId,
      );

      const validatedCustomData =
        await this.customFieldsService.validateCustomData(
          tx,
          ctx.companyId,
          'payment_entry',
          dto.customData ?? {},
          { allowUnknownKeys: true },
        );

      // Default the payment currency to the bank/cash account's own currency; an explicit
      // currency must equal it (the GL line posts the money to that account) (R2 m5).
      const { currencyCode, exchangeRate } = await this.resolveCurrencyAndRate(
        tx,
        ctx.companyId,
        dto.paymentDate,
        dto.currencyCode ?? bankAccount.currencyCode,
        dto.exchangeRate,
      );
      this.assertCurrencyMatchesBankAccount(bankAccount, currencyCode);

      const baseAmount = convertCurrency({ amount, exchangeRate });
      assertWithinLedgerRange('Payment base amount', baseAmount);

      const validatedAllocations = await this.validateAllocationsDraft(tx, ctx, {
        paymentType: dto.paymentType,
        partnerId: dto.partnerId,
        currencyCode,
        amount,
        allocations: dto.allocations ?? [],
      });

      // Drafts may be dated in any fiscal year (period enforcement happens on post), so
      // provision the (branch, docType, fiscalYear) counter idempotently before allocating.
      await this.sequenceService.ensureSequence(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'PAY',
        fiscalYear: Number(dto.paymentDate.slice(0, 4)),
        prefix: 'PAY',
        padding: 5,
      });
      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'PAY',
        date: dto.paymentDate,
      });

      const [created] = await tx
        .insert(paymentEntries)
        .values({
          companyId: ctx.companyId,
          branchId,
          docNumber: formattedNumber,
          paymentType: dto.paymentType,
          partnerId: dto.partnerId,
          bankCashAccountId: dto.bankCashAccountId,
          paymentDate: dto.paymentDate,
          paymentMethod: dto.paymentMethod ?? 'BANK_TRANSFER',
          referenceNo: dto.referenceNo ?? null,
          currencyCode,
          exchangeRate,
          amount,
          baseAmount,
          status: 'DRAFT',
          currentWorkflowStep: 0,
          journalEntryId: null,
          reversedByPaymentId: null,
          memo: dto.memo ?? null,
          customData: validatedCustomData,
          createdByUserId: ctx.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create payment entry');
      }

      let insertedAllocations: PaymentAllocationSelect[] = [];
      if (validatedAllocations.length > 0) {
        insertedAllocations = await tx
          .insert(paymentAllocations)
          .values(
            validatedAllocations.map((alloc) => ({
              paymentEntryId: created.id,
              targetType: alloc.targetType,
              targetId: alloc.targetId,
              allocatedAmount: alloc.allocatedAmount,
            })),
          )
          .returning();
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId,
        actorUserId: ctx.userId,
        entityType: 'payment_entry',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          docNumber: created.docNumber,
          paymentType: created.paymentType,
          partnerId: created.partnerId,
          bankCashAccountId: created.bankCashAccountId,
          currencyCode: created.currencyCode,
          exchangeRate: created.exchangeRate,
          amount: created.amount,
          baseAmount: created.baseAmount,
          status: created.status,
          allocationCount: insertedAllocations.length,
          customData: created.customData,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return { ...created, allocations: insertedAllocations };
    });
  }

  async updatePayment(
    ctx: RequestContextData,
    id: string,
    dto: UpdatePaymentEntryDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const existing = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: existing.companyId,
        branchId: existing.branchId,
        createdByUserId: existing.createdByUserId,
      });

      if (existing.status !== 'DRAFT') {
        throw new ConflictException(
          `Cannot modify payment entry in status '${existing.status}'; only DRAFT payments can be updated`,
        );
      }

      const nextPartnerId = dto.partnerId ?? existing.partnerId;
      if (dto.partnerId !== undefined) {
        await this.validatePaymentPartner(
          tx,
          ctx.companyId,
          existing.paymentType,
          nextPartnerId,
        );
      }

      const nextBankCashAccountId =
        dto.bankCashAccountId ?? existing.bankCashAccountId;
      const nextBankAccount =
        dto.bankCashAccountId !== undefined
          ? await this.validateBankCashAccountRef(
              tx,
              ctx,
              nextBankCashAccountId,
            )
          : await this.loadBankCashAccountRow(
              tx,
              ctx.companyId,
              nextBankCashAccountId,
            );

      const nextPaymentDate = dto.paymentDate ?? existing.paymentDate;
      const nextCustomData =
        dto.customData !== undefined
          ? await this.customFieldsService.validateCustomData(
              tx,
              ctx.companyId,
              'payment_entry',
              dto.customData,
              { allowUnknownKeys: true },
            )
          : existing.customData;

      const { currencyCode, exchangeRate } = await this.resolveCurrencyAndRate(
        tx,
        ctx.companyId,
        nextPaymentDate,
        dto.currencyCode ?? existing.currencyCode,
        dto.exchangeRate ??
          (dto.currencyCode &&
          dto.currencyCode.toUpperCase() !== existing.currencyCode.toUpperCase()
            ? undefined
            : existing.exchangeRate),
      );

      this.assertCurrencyMatchesBankAccount(nextBankAccount, currencyCode);

      const nextAmount =
        dto.amount !== undefined ? roundMoney(dto.amount) : existing.amount;
      if (toDecimal(nextAmount).lte(0)) {
        throw new BadRequestException(
          'Payment amount must be greater than zero',
        );
      }
      assertWithinLedgerRange('Payment amount', nextAmount);
      const nextBaseAmount = convertCurrency({
        amount: nextAmount,
        exchangeRate,
      });
      assertWithinLedgerRange('Payment base amount', nextBaseAmount);

      const existingAllocations = await this.fetchAllocations(tx, existing.id);
      const rawAllocationsToValidate =
        dto.allocations !== undefined
          ? dto.allocations
          : existingAllocations.map((a) => ({
              targetType: a.targetType,
              targetId: a.targetId,
              allocatedAmount: a.allocatedAmount,
            }));

      const validatedAllocations = await this.validateAllocationsDraft(tx, ctx, {
        paymentType: existing.paymentType,
        partnerId: nextPartnerId,
        currencyCode,
        amount: nextAmount,
        allocations: rawAllocationsToValidate,
      });

      let finalAllocations: PaymentAllocationSelect[];
      if (dto.allocations !== undefined) {
        await tx
          .delete(paymentAllocations)
          .where(eq(paymentAllocations.paymentEntryId, existing.id));

        if (validatedAllocations.length > 0) {
          finalAllocations = await tx
            .insert(paymentAllocations)
            .values(
              validatedAllocations.map((alloc) => ({
                paymentEntryId: existing.id,
                targetType: alloc.targetType,
                targetId: alloc.targetId,
                allocatedAmount: alloc.allocatedAmount,
              })),
            )
            .returning();
        } else {
          finalAllocations = [];
        }
      } else {
        finalAllocations = existingAllocations;
      }

      const [updated] = await tx
        .update(paymentEntries)
        .set({
          partnerId: nextPartnerId,
          bankCashAccountId: nextBankCashAccountId,
          paymentDate: nextPaymentDate,
          paymentMethod: dto.paymentMethod ?? existing.paymentMethod,
          referenceNo:
            dto.referenceNo !== undefined
              ? dto.referenceNo
              : existing.referenceNo,
          currencyCode,
          exchangeRate,
          amount: nextAmount,
          baseAmount: nextBaseAmount,
          memo: dto.memo !== undefined ? dto.memo : existing.memo,
          customData: nextCustomData,
          updatedAt: new Date(),
        })
        .where(eq(paymentEntries.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: existing.branchId,
        actorUserId: ctx.userId,
        entityType: 'payment_entry',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          partnerId: existing.partnerId,
          bankCashAccountId: existing.bankCashAccountId,
          amount: existing.amount,
          baseAmount: existing.baseAmount,
          paymentDate: existing.paymentDate,
        },
        afterData: {
          partnerId: updated?.partnerId ?? nextPartnerId,
          bankCashAccountId:
            updated?.bankCashAccountId ?? nextBankCashAccountId,
          amount: updated?.amount ?? nextAmount,
          baseAmount: updated?.baseAmount ?? nextBaseAmount,
          paymentDate: updated?.paymentDate ?? nextPaymentDate,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return { ...(updated ?? existing), allocations: finalAllocations };
    });
  }

  private async runWorkflowTransitionInTx(
    tx: ErpTransaction,
    ctx: RequestContextData,
    payment: PaymentEntrySelect,
    action: 'SUBMIT' | 'APPROVE' | 'REJECT',
    dto: WorkflowCommentBodyDto,
  ) {
    const wf = await this.workflowService.transition(tx, {
      companyId: ctx.companyId,
      branchId: payment.branchId,
      docType: 'PAYMENT_ENTRY',
      docId: payment.id,
      currentStatus: payment.status,
      currentStep: payment.currentWorkflowStep,
      action,
      actorUserId: ctx.userId,
      actorRoleIds: ctx.roleIds,
      allowAdminOverride: ctx.roles.includes('ADMIN'),
      amount: payment.baseAmount,
      comment: dto.comment,
    });

    const [updated] = await tx
      .update(paymentEntries)
      .set({
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
        updatedAt: new Date(),
      })
      .where(eq(paymentEntries.id, payment.id))
      .returning();

    await this.auditService.log(tx, {
      companyId: ctx.companyId,
      branchId: payment.branchId,
      actorUserId: ctx.userId,
      entityType: 'payment_entry',
      entityId: payment.id,
      action,
      beforeData: {
        status: payment.status,
        currentWorkflowStep: payment.currentWorkflowStep,
      },
      afterData: {
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
        comment: dto.comment ?? null,
      },
      correlationId: ctx.correlationId,
      ipAddress: ctx.ipAddress ?? null,
    });

    const allocations = await this.fetchAllocations(tx, payment.id);
    return {
      ...(updated ?? {
        ...payment,
        status: wf.nextStatus,
        currentWorkflowStep: wf.nextStep,
      }),
      allocations,
    };
  }

  async submitPayment(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const payment = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: payment.companyId,
        branchId: payment.branchId,
        createdByUserId: payment.createdByUserId,
      });

      return this.runWorkflowTransitionInTx(tx, ctx, payment, 'SUBMIT', dto);
    });
  }

  async approvePayment(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const payment = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: payment.companyId,
        branchId: payment.branchId,
        createdByUserId: payment.createdByUserId,
      });

      if (payment.status === 'APPROVED' && payment.currentWorkflowStep === 0) {
        const allocations = await this.fetchAllocations(tx, payment.id);

        await this.auditService.log(tx, {
          companyId: ctx.companyId,
          branchId: payment.branchId,
          actorUserId: ctx.userId,
          entityType: 'payment_entry',
          entityId: payment.id,
          action: 'APPROVE',
          beforeData: {
            status: payment.status,
            currentWorkflowStep: payment.currentWorkflowStep,
          },
          afterData: {
            status: payment.status,
            currentWorkflowStep: payment.currentWorkflowStep,
            comment: dto.comment ?? null,
            idempotent: true,
          },
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });

        return { ...payment, allocations };
      }

      return this.runWorkflowTransitionInTx(tx, ctx, payment, 'APPROVE', dto);
    });
  }

  async rejectPayment(
    ctx: RequestContextData,
    id: string,
    dto: WorkflowCommentBodyDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const payment = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: payment.companyId,
        branchId: payment.branchId,
        createdByUserId: payment.createdByUserId,
      });

      return this.runWorkflowTransitionInTx(tx, ctx, payment, 'REJECT', dto);
    });
  }

  async postPayment(
    ctx: RequestContextData,
    id: string,
    dto: PostPaymentEntryDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const payment = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: payment.companyId,
        branchId: payment.branchId,
        createdByUserId: payment.createdByUserId,
      });

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: payment.branchId,
        docType: 'PAYMENT_ENTRY',
        docId: payment.id,
        currentStatus: payment.status,
        currentStep: payment.currentWorkflowStep,
        action: 'POST',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: payment.baseAmount,
      });

      const postingDate = dto.postingDate ?? payment.paymentDate;
      await this.orgService.requireOpenFiscalPeriod(
        tx,
        ctx.companyId,
        postingDate,
      );

      const [company] = await tx
        .select()
        .from(companies)
        .where(eq(companies.id, ctx.companyId))
        .limit(1);

      if (!company) {
        throw new NotFoundException(`Company '${ctx.companyId}' not found`);
      }

      const bankAccount = await this.validateBankCashAccountRef(
        tx,
        ctx,
        payment.bankCashAccountId,
      );
      await this.validateBankGlAccount(
        tx,
        ctx.companyId,
        bankAccount.glAccountId,
      );
      this.assertCurrencyMatchesBankAccount(bankAccount, payment.currencyCode);

      const partner = await this.validatePaymentPartner(
        tx,
        ctx.companyId,
        payment.paymentType,
        payment.partnerId,
      );

      const allocations = await this.fetchAllocations(tx, payment.id);
      const sortedAllocations = sortAllocationsDeterministically(allocations);
      const postedAt = new Date();

      let totalAllocated = '0.0000';
      // Per-allocation settlement at the TARGET document's exchange rate: the receivable /
      // payable is relieved at the rate it was booked, and the difference against the cash
      // leg (booked at the payment rate) is the realized FX gain/loss (R2 M9).
      const settlementByRate = new Map<string, string>();
      const addSettlement = (rate: string, amount: string): void => {
        settlementByRate.set(
          rate,
          addMoney(settlementByRate.get(rate) ?? '0.0000', amount),
        );
      };
      for (const alloc of sortedAllocations) {
        totalAllocated = addMoney(totalAllocated, alloc.allocatedAmount);

        if (alloc.targetType === 'SALES_INVOICE') {
          if (payment.paymentType !== 'RECEIPT') {
            throw new UnprocessableEntityException(
              'Only RECEIPT payments can allocate to SALES_INVOICE targets',
            );
          }
          const target = await this.lockSalesTargetForUpdate(
            tx,
            ctx.companyId,
            alloc.targetId,
          );
          assertRecordScope(ctx, {
            companyId: target.company_id,
            branchId: target.branch_id,
            createdByUserId: target.created_by_user_id,
          });
          if (target.doc_type !== 'INVOICE') {
            throw new UnprocessableEntityException(
              `Target sales document '${target.doc_number}' is not an INVOICE`,
            );
          }
          if (target.status !== 'POSTED') {
            throw new ConflictException(
              `Target sales invoice '${target.doc_number}' is not POSTED`,
            );
          }
          if (target.partner_id !== payment.partnerId) {
            throw new UnprocessableEntityException(
              `Target sales invoice '${target.doc_number}' partner mismatch`,
            );
          }
          if (
            target.currency_code.toUpperCase() !==
            payment.currencyCode.toUpperCase()
          ) {
            throw new UnprocessableEntityException(
              `Target sales invoice '${target.doc_number}' currency mismatch`,
            );
          }
          const openBalance = openBalanceOf({
            grandTotal: target.grand_total,
            paidAmount: target.paid_amount,
            creditedAmount: target.credited_amount,
          });
          if (toDecimal(alloc.allocatedAmount).gt(toDecimal(openBalance))) {
            throw new ConflictException(
              `Allocation ${alloc.allocatedAmount} exceeds open balance ${openBalance} on sales invoice '${target.doc_number}'`,
            );
          }
          const nextPaidAmount = addMoney(
            target.paid_amount,
            alloc.allocatedAmount,
          );
          await tx
            .update(salesDocuments)
            .set({
              paidAmount: nextPaidAmount,
              updatedAt: postedAt,
            })
            .where(eq(salesDocuments.id, target.id));
          addSettlement(
            roundRate(target.exchange_rate ?? '1.000000'),
            alloc.allocatedAmount,
          );
        } else {
          if (payment.paymentType !== 'PAYMENT') {
            throw new UnprocessableEntityException(
              'Only PAYMENT entries can allocate to SUPPLIER_BILL targets',
            );
          }
          const target = await this.lockPurchaseTargetForUpdate(
            tx,
            ctx.companyId,
            alloc.targetId,
          );
          assertRecordScope(ctx, {
            companyId: target.company_id,
            branchId: target.branch_id,
            createdByUserId: target.created_by_user_id,
          });
          if (target.doc_type !== 'BILL') {
            throw new UnprocessableEntityException(
              `Target purchase document '${target.doc_number}' is not a BILL`,
            );
          }
          if (target.status !== 'POSTED') {
            throw new ConflictException(
              `Target supplier bill '${target.doc_number}' is not POSTED`,
            );
          }
          if (target.partner_id !== payment.partnerId) {
            throw new UnprocessableEntityException(
              `Target supplier bill '${target.doc_number}' partner mismatch`,
            );
          }
          if (
            target.currency_code.toUpperCase() !==
            payment.currencyCode.toUpperCase()
          ) {
            throw new UnprocessableEntityException(
              `Target supplier bill '${target.doc_number}' currency mismatch`,
            );
          }
          const openBalance = openBalanceOf({
            grandTotal: target.grand_total,
            paidAmount: target.paid_amount,
            creditedAmount: target.credited_amount,
          });
          if (toDecimal(alloc.allocatedAmount).gt(toDecimal(openBalance))) {
            throw new ConflictException(
              `Allocation ${alloc.allocatedAmount} exceeds open balance ${openBalance} on supplier bill '${target.doc_number}'`,
            );
          }
          const nextPaidAmount = addMoney(
            target.paid_amount,
            alloc.allocatedAmount,
          );
          await tx
            .update(purchaseDocuments)
            .set({
              paidAmount: nextPaidAmount,
              updatedAt: postedAt,
            })
            .where(eq(purchaseDocuments.id, target.id));
          addSettlement(
            roundRate(target.exchange_rate ?? '1.000000'),
            alloc.allocatedAmount,
          );
        }
      }

      if (toDecimal(totalAllocated).gt(toDecimal(payment.amount))) {
        throw new BadRequestException(
          `Total allocated amount (${totalAllocated}) exceeds payment amount (${payment.amount})`,
        );
      }

      const controlAccountId =
        payment.paymentType === 'RECEIPT'
          ? await this.resolveCompanyAccountId(tx, ctx.companyId, {
              preferredAccountId: partner.arAccountId,
              subTypes: ['RECEIVABLE'],
              fallbackCodes: ['1120'],
              label: 'Accounts Receivable',
            })
          : await this.resolveCompanyAccountId(tx, ctx.companyId, {
              preferredAccountId: partner.apAccountId,
              subTypes: ['PAYABLE'],
              fallbackCodes: ['2110'],
              label: 'Accounts Payable',
            });

      // Unallocated remainder (on-account) stays at the payment's own rate.
      const paymentRate = roundRate(payment.exchangeRate);
      const unallocated = subMoney(payment.amount, totalAllocated);
      if (toDecimal(unallocated).gt(0)) {
        addSettlement(paymentRate, unallocated);
      }
      const settlementRates = Array.from(settlementByRate.keys());
      const hasRealizedFx = settlementRates.some((r) => r !== paymentRate);

      const isReceipt = payment.paymentType === 'RECEIPT';
      const settlementLines: PostJournalLineInput[] = settlementRates.map(
        (rate) => ({
          accountId: controlAccountId,
          partnerId: payment.partnerId,
          description: `${isReceipt ? 'AR' : 'AP'} settlement ${payment.docNumber}`,
          currencyCode: payment.currencyCode,
          exchangeRate: rate,
          debit: isReceipt ? '0.0000' : settlementByRate.get(rate)!,
          credit: isReceipt ? settlementByRate.get(rate)! : '0.0000',
        }),
      );
      const bankLine: PostJournalLineInput = {
        accountId: bankAccount.glAccountId,
        description: `${isReceipt ? 'Receipt' : 'Payment'} ${payment.docNumber}`,
        currencyCode: payment.currencyCode,
        exchangeRate: payment.exchangeRate,
        debit: isReceipt ? payment.amount : '0.0000',
        credit: isReceipt ? '0.0000' : payment.amount,
      };
      const jeLines: PostJournalLineInput[] = isReceipt
        ? [bankLine, ...settlementLines]
        : [...settlementLines, bankLine];

      await this.reconcileFxRoundingInTx(
        tx,
        ctx.companyId,
        payment.docNumber,
        company.baseCurrencyCode,
        jeLines,
        hasRealizedFx ? 'Realized FX gain/loss' : 'FX rounding adjustment',
      );

      const je = await this.postingEngineService.postEntry(tx, {
        companyId: ctx.companyId,
        branchId: payment.branchId,
        postingDate,
        sourceModule: 'treasury',
        sourceDocType: 'PAYMENT_ENTRY',
        sourceDocId: payment.id,
        sourceDocNumber: payment.docNumber,
        memo: payment.memo ?? `${payment.paymentType} ${payment.docNumber}`,
        postedByUserId: ctx.userId,
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
        lines: jeLines,
      });

      const [posted] = await tx
        .update(paymentEntries)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          journalEntryId: je.id,
          postedByUserId: ctx.userId,
          postedAt,
          updatedAt: postedAt,
        })
        .where(eq(paymentEntries.id, payment.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: payment.branchId,
        actorUserId: ctx.userId,
        entityType: 'payment_entry',
        entityId: payment.id,
        action: 'POST',
        beforeData: { status: payment.status },
        afterData: {
          status: wf.nextStatus,
          journalEntryId: je.id,
          allocationCount: sortedAllocations.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...(posted ?? {
          ...payment,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          journalEntryId: je.id,
          postedByUserId: ctx.userId,
          postedAt,
        }),
        allocations,
      };
    });
  }

  async reversePayment(
    ctx: RequestContextData,
    id: string,
    dto: ReversePaymentEntryDto,
  ) {
    return withTransaction(this.db, async (tx) => {
      const payment = await this.lockPaymentForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: payment.companyId,
        branchId: payment.branchId,
        createdByUserId: payment.createdByUserId,
      });

      if (payment.status === 'REVERSED') {
        throw new ConflictException('Payment entry has already been reversed');
      }

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: payment.branchId,
        docType: 'PAYMENT_ENTRY',
        docId: payment.id,
        currentStatus: payment.status,
        currentStep: payment.currentWorkflowStep,
        action: 'REVERSE',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: payment.baseAmount,
        comment: dto.reason,
      });

      const allocations = await this.fetchAllocations(tx, payment.id);
      const sortedAllocations = sortAllocationsDeterministically(allocations);
      const reversedAt = new Date();

      for (const alloc of sortedAllocations) {
        if (alloc.targetType === 'SALES_INVOICE') {
          const target = await this.lockSalesTargetForUpdate(
            tx,
            ctx.companyId,
            alloc.targetId,
          );
          if (toDecimal(target.paid_amount).lt(toDecimal(alloc.allocatedAmount))) {
            throw new ConflictException(
              `Cannot reverse allocation on sales invoice '${target.doc_number}': paidAmount (${target.paid_amount}) is less than allocatedAmount (${alloc.allocatedAmount})`,
            );
          }
          const nextPaidAmount = subMoney(
            target.paid_amount,
            alloc.allocatedAmount,
          );
          await tx
            .update(salesDocuments)
            .set({
              paidAmount: nextPaidAmount,
              updatedAt: reversedAt,
            })
            .where(eq(salesDocuments.id, target.id));
        } else {
          const target = await this.lockPurchaseTargetForUpdate(
            tx,
            ctx.companyId,
            alloc.targetId,
          );
          if (toDecimal(target.paid_amount).lt(toDecimal(alloc.allocatedAmount))) {
            throw new ConflictException(
              `Cannot reverse allocation on supplier bill '${target.doc_number}': paidAmount (${target.paid_amount}) is less than allocatedAmount (${alloc.allocatedAmount})`,
            );
          }
          const nextPaidAmount = subMoney(
            target.paid_amount,
            alloc.allocatedAmount,
          );
          await tx
            .update(purchaseDocuments)
            .set({
              paidAmount: nextPaidAmount,
              updatedAt: reversedAt,
            })
            .where(eq(purchaseDocuments.id, target.id));
        }
      }

      let contraEntryId: string | null = null;
      if (payment.journalEntryId) {
        const contra = await this.postingEngineService.reverseEntry(tx, {
          companyId: ctx.companyId,
          entryId: payment.journalEntryId,
          actorUserId: ctx.userId,
          postingDate: dto.postingDate,
          reason: dto.reason,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });
        contraEntryId = contra.id;
      }

      const [reversed] = await tx
        .update(paymentEntries)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          updatedAt: reversedAt,
        })
        .where(eq(paymentEntries.id, payment.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: payment.branchId,
        actorUserId: ctx.userId,
        entityType: 'payment_entry',
        entityId: payment.id,
        action: 'REVERSE',
        beforeData: {
          status: payment.status,
          journalEntryId: payment.journalEntryId,
        },
        afterData: {
          status: wf.nextStatus,
          contraJournalEntryId: contraEntryId,
          reason: dto.reason ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...(reversed ?? {
          ...payment,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
        }),
        allocations,
      };
    });
  }
}
