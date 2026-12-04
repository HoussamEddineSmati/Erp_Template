import { randomUUID } from 'node:crypto';
import {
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
  journalEntryLines,
  lte,
  partners,
  sql,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  type DecimalValue,
  assertBalanced,
  convertCurrency,
  hasPermission,
  roundMoney,
  roundRate,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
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
import { AccountingConfigService } from './accounting-config.service';
import type {
  CreateManualJournalDto,
  ListJournalsQueryDto,
  ReverseJournalDto,
} from './accounting.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

/** Provenance stamped on every journal created through POST /accounting/journals (R2 m1). */
export const MANUAL_JOURNAL_SOURCE_MODULE = 'ACCOUNTING';
export const MANUAL_JOURNAL_SOURCE_DOC_TYPE = 'MANUAL_JOURNAL';

/**
 * Control accounts whose balances are owned by sub-ledgers (AR/AP/Inventory/GRNI). Manual journals
 * may only touch them with `accounting:journal:post_control` (R2 m1).
 */
export const CONTROL_ACCOUNT_SUB_TYPES: readonly string[] = [
  'RECEIVABLE',
  'PAYABLE',
  'INVENTORY',
  'GRNI',
];

/** numeric(19,4) holds < 1e15; anything larger must be a 422, not a database 22003. */
const MAX_LEDGER_AMOUNT = toDecimal('999999999999999.9999');

export interface PostJournalLineInput {
  accountId: string;
  partnerId?: string | null;
  costCenterCode?: string | null;
  description?: string | null;
  currencyCode?: string;
  exchangeRate?: DecimalValue;
  debit: DecimalValue;
  credit: DecimalValue;
}

export interface PostJournalEntryInput {
  companyId: string;
  branchId?: string | null;
  postingDate: string;
  sourceModule: string;
  sourceDocType: string;
  sourceDocId?: string;
  sourceDocNumber?: string;
  memo?: string | null;
  customData?: Record<string, unknown>;
  postedByUserId: string;
  correlationId?: string | null;
  ipAddress?: string | null;
  lines: PostJournalLineInput[];
}

export interface ReverseJournalEntryInput {
  companyId: string;
  entryId: string;
  actorUserId: string;
  postingDate?: string;
  reason?: string;
  correlationId?: string | null;
  ipAddress?: string | null;
  /**
   * Extra base-currency lines appended to the contra entry (must balance among themselves).
   * Used when the stock reversal absorbed a rounding residue into its cost (R2 m9), so the GL
   * inventory account stays equal to the stock value: the contra mirrors the original entry
   * plus this correction.
   */
  extraLines?: ReadonlyArray<ReverseExtraLineInput>;
}

export interface ReverseExtraLineInput {
  accountId: string;
  description?: string | null;
  debit: DecimalValue;
  credit: DecimalValue;
}

interface LockedJournalRow {
  id: string;
  company_id: string;
  branch_id: string;
  entry_number: string;
  posting_date: string;
  source_module: string;
  source_doc_type: string;
  source_doc_id: string;
  source_doc_number: string;
  status: 'POSTED' | 'REVERSED';
  reversed_by_entry_id: string | null;
  reversal_of_entry_id: string | null;
  total_debit: string;
  total_credit: string;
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

@Injectable()
export class PostingEngineService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly orgService: OrgService,
    private readonly sequenceService: SequenceService,
    private readonly auditService: AuditService,
    private readonly customFieldsService: CustomFieldsService,
    private readonly accountingConfigService: AccountingConfigService,
  ) {}

  private async resolveBranchId(
    tx: ErpTransaction,
    companyId: string,
    requestedBranchId?: string | null,
  ): Promise<string> {
    if (requestedBranchId) {
      const [branch] = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, requestedBranchId),
            eq(branches.companyId, companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new NotFoundException(
          `Branch '${requestedBranchId}' not found in active company`,
        );
      }
      return branch.id;
    }

    const [hqBranch] = await tx
      .select({ id: branches.id })
      .from(branches)
      .where(and(eq(branches.companyId, companyId), eq(branches.isActive, true)))
      .orderBy(desc(branches.isHeadquarters), asc(branches.code))
      .limit(1);

    if (!hqBranch) {
      throw new UnprocessableEntityException(
        'No active branch configured for company',
      );
    }
    return hqBranch.id;
  }

  async postEntry(tx: ErpTransaction, input: PostJournalEntryInput) {
    // Gate 1: Minimum 2 lines, non-negative amounts, mutually exclusive debit/credit
    if (input.lines.length < 2) {
      throw new UnprocessableEntityException(
        'Journal entry must have at least 2 lines',
      );
    }

    const [company] = await tx
      .select({
        id: companies.id,
        baseCurrencyCode: companies.baseCurrencyCode,
      })
      .from(companies)
      .where(eq(companies.id, input.companyId))
      .limit(1);

    if (!company) {
      throw new NotFoundException(
        `Company '${input.companyId}' not found`,
      );
    }

    // Gate 2: Multi-currency conversion using decimal.js
    const convertedLines: Array<{
      lineNo: number;
      accountId: string;
      partnerId: string | null;
      costCenterCode: string | null;
      description: string | null;
      currencyCode: string;
      exchangeRate: string;
      debit: string;
      credit: string;
      baseDebit: string;
      baseCredit: string;
    }> = [];

    for (let i = 0; i < input.lines.length; i += 1) {
      const line = input.lines[i]!;
      const dDebit = toDecimal(line.debit);
      const dCredit = toDecimal(line.credit);

      if (dDebit.lt(0) || dCredit.lt(0)) {
        throw new UnprocessableEntityException(
          `Line ${i + 1}: debit and credit must be non-negative`,
        );
      }
      const hasDebit = dDebit.gt(0);
      const hasCredit = dCredit.gt(0);
      if (hasDebit === hasCredit) {
        throw new UnprocessableEntityException(
          `Line ${i + 1}: each journal line must have either a positive debit or a positive credit, not both or neither`,
        );
      }

      const lineCurrency = (
        line.currencyCode ?? company.baseCurrencyCode
      ).toUpperCase();
      let resolvedRate: string;
      if (line.exchangeRate !== undefined) {
        const dRate = toDecimal(line.exchangeRate);
        if (dRate.lte(0)) {
          throw new UnprocessableEntityException(
            `Line ${i + 1}: exchangeRate must be greater than zero`,
          );
        }
        resolvedRate = roundRate(dRate);
      } else {
        resolvedRate = await this.accountingConfigService.resolveExchangeRate(
          tx,
          input.companyId,
          lineCurrency,
          company.baseCurrencyCode,
          input.postingDate,
        );
      }

      const debitStr = roundMoney(dDebit);
      const creditStr = roundMoney(dCredit);
      const baseDebit = convertCurrency({
        amount: debitStr,
        exchangeRate: resolvedRate,
      });
      const baseCredit = convertCurrency({
        amount: creditStr,
        exchangeRate: resolvedRate,
      });

      convertedLines.push({
        lineNo: i + 1,
        accountId: line.accountId,
        partnerId: line.partnerId ?? null,
        costCenterCode: line.costCenterCode ?? null,
        description: line.description ?? null,
        currencyCode: lineCurrency,
        exchangeRate: resolvedRate,
        debit: debitStr,
        credit: creditStr,
        baseDebit,
        baseCredit,
      });
    }

    // Gate 3: Double-entry balance equality SUM(baseDebit) === SUM(baseCredit)
    const balance = assertBalanced(convertedLines);
    if (!balance.isBalanced) {
      throw new UnprocessableEntityException(
        `Unbalanced journal entry: totalDebit=${balance.totalDebit}, totalCredit=${balance.totalCredit}, difference=${balance.difference}`,
      );
    }

    // Gate 3b: numeric(19,4) overflow guard (document and base amounts, totals)
    for (const line of convertedLines) {
      for (const amount of [
        line.debit,
        line.credit,
        line.baseDebit,
        line.baseCredit,
      ]) {
        if (toDecimal(amount).gt(MAX_LEDGER_AMOUNT)) {
          throw new UnprocessableEntityException(
            `Line ${line.lineNo}: amount exceeds the maximum supported value (< 1,000,000,000,000,000)`,
          );
        }
      }
    }
    if (
      toDecimal(balance.totalDebit).gt(MAX_LEDGER_AMOUNT) ||
      toDecimal(balance.totalCredit).gt(MAX_LEDGER_AMOUNT)
    ) {
      throw new UnprocessableEntityException(
        'Journal entry total exceeds the maximum supported value (< 1,000,000,000,000,000)',
      );
    }

    // Gate 4: Open fiscal period enforcement
    const period = await this.orgService.requireOpenFiscalPeriod(
      tx,
      input.companyId,
      input.postingDate,
    );

    // Gate 5: Active company-owned leaf accounts only
    const distinctAccountIds = Array.from(
      new Set(convertedLines.map((l) => l.accountId)),
    );
    const accountRows = await tx
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, input.companyId),
          inArray(accounts.id, distinctAccountIds),
        ),
      );

    if (accountRows.length !== distinctAccountIds.length) {
      throw new NotFoundException(
        'One or more journal line accounts do not exist in active company',
      );
    }

    const accountMap = new Map(accountRows.map((a) => [a.id, a]));
    for (const acc of accountRows) {
      if (!acc.isActive) {
        throw new UnprocessableEntityException(
          `Account '${acc.code}' is inactive and cannot be posted to`,
        );
      }
      if (acc.isGroup) {
        throw new UnprocessableEntityException(
          `Account '${acc.code}' is a group/summary account and cannot be posted to directly`,
        );
      }
    }

    // Gate 6: Control account partner enforcement (requiresPartner or RECEIVABLE/PAYABLE)
    const partnerIdsToValidate = new Set<string>();
    for (const line of convertedLines) {
      const acc = accountMap.get(line.accountId)!;
      const needsPartner =
        acc.requiresPartner ||
        acc.subType === 'RECEIVABLE' ||
        acc.subType === 'PAYABLE';
      if (needsPartner && !line.partnerId) {
        throw new UnprocessableEntityException(
          `Account '${acc.code}' (${acc.nameEn}) requires partnerId on journal line ${line.lineNo}`,
        );
      }
      if (line.partnerId) {
        partnerIdsToValidate.add(line.partnerId);
      }
    }

    if (partnerIdsToValidate.size > 0) {
      const partnerIdList = Array.from(partnerIdsToValidate);
      const partnerRows = await tx
        .select({ id: partners.id })
        .from(partners)
        .where(
          and(
            eq(partners.companyId, input.companyId),
            inArray(partners.id, partnerIdList),
          ),
        );
      if (partnerRows.length !== partnerIdList.length) {
        throw new NotFoundException(
          'One or more journal line partners do not exist in active company',
        );
      }
    }

    // Gate 7: Branch resolution, customData validation, gapless sequence, insert & audit
    const resolvedBranchId = await this.resolveBranchId(
      tx,
      input.companyId,
      input.branchId,
    );

    const validatedCustomData =
      await this.customFieldsService.validateCustomData(
        tx,
        input.companyId,
        'journal_entry',
        input.customData ?? {},
      );

    const jeId = randomUUID();
    // Year rollover: provision the (branch, JE, year) counter before taking the gapless value.
    await this.sequenceService.ensureSequenceForDate(tx, {
      companyId: input.companyId,
      branchId: resolvedBranchId,
      docType: 'JE',
      date: input.postingDate,
    });
    const { formattedNumber } = await this.sequenceService.nextValue(tx, {
      companyId: input.companyId,
      branchId: resolvedBranchId,
      docType: 'JE',
      date: input.postingDate,
    });

    const sourceDocId = input.sourceDocId ?? jeId;
    const sourceDocNumber = input.sourceDocNumber ?? formattedNumber;

    const [createdEntry] = await tx
      .insert(journalEntries)
      .values({
        id: jeId,
        companyId: input.companyId,
        branchId: resolvedBranchId,
        fiscalPeriodId: period.id,
        entryNumber: formattedNumber,
        postingDate: input.postingDate,
        sourceModule: input.sourceModule,
        sourceDocType: input.sourceDocType,
        sourceDocId,
        sourceDocNumber,
        memo: input.memo ?? null,
        status: 'POSTED',
        totalDebit: balance.totalDebit,
        totalCredit: balance.totalCredit,
        customData: validatedCustomData,
        postedByUserId: input.postedByUserId,
      })
      .returning();

    if (!createdEntry) {
      throw new Error('Failed to insert journal entry');
    }

    const insertedLines = await tx
      .insert(journalEntryLines)
      .values(
        convertedLines.map((line) => ({
          journalEntryId: createdEntry.id,
          lineNo: line.lineNo,
          accountId: line.accountId,
          partnerId: line.partnerId,
          costCenterCode: line.costCenterCode,
          description: line.description,
          currencyCode: line.currencyCode,
          exchangeRate: line.exchangeRate,
          debit: line.debit,
          credit: line.credit,
          baseDebit: line.baseDebit,
          baseCredit: line.baseCredit,
        })),
      )
      .returning();

    await this.auditService.log(tx, {
      companyId: input.companyId,
      branchId: resolvedBranchId,
      actorUserId: input.postedByUserId,
      entityType: 'JOURNAL_ENTRY',
      entityId: createdEntry.id,
      action: 'POST',
      afterData: {
        entryNumber: createdEntry.entryNumber,
        postingDate: createdEntry.postingDate,
        sourceModule: createdEntry.sourceModule,
        sourceDocType: createdEntry.sourceDocType,
        sourceDocId: createdEntry.sourceDocId,
        totalDebit: createdEntry.totalDebit,
        totalCredit: createdEntry.totalCredit,
      },
      correlationId: input.correlationId ?? null,
      ipAddress: input.ipAddress ?? null,
    });

    return {
      ...createdEntry,
      lines: insertedLines,
    };
  }

  async reverseEntry(tx: ErpTransaction, params: ReverseJournalEntryInput) {
    const lockRes = await tx.execute(
      sql`SELECT id, company_id, branch_id, entry_number, posting_date, source_module, source_doc_type, source_doc_id, source_doc_number, status, reversed_by_entry_id, reversal_of_entry_id, total_debit, total_credit
          FROM journal_entries
          WHERE id = ${params.entryId}
            AND company_id = ${params.companyId}
          FOR UPDATE`,
    );
    const lockedRows = extractRows<LockedJournalRow>(lockRes);
    const original = lockedRows[0];

    if (!original) {
      throw new NotFoundException(
        `Journal entry '${params.entryId}' not found in active company`,
      );
    }

    if (
      original.status === 'REVERSED' ||
      original.reversed_by_entry_id !== null
    ) {
      throw new ConflictException(
        `Journal entry '${original.entry_number}' has already been reversed`,
      );
    }

    if (original.reversal_of_entry_id) {
      throw new ConflictException(
        `Journal entry '${original.entry_number}' is a contra-reversal entry and cannot be reversed`,
      );
    }

    const reversalDate = params.postingDate ?? original.posting_date;
    if (reversalDate < original.posting_date) {
      throw new UnprocessableEntityException(
        `Reversal date ${reversalDate} cannot precede the original posting date ${original.posting_date} of '${original.entry_number}'`,
      );
    }
    const period = await this.orgService.requireOpenFiscalPeriod(
      tx,
      params.companyId,
      reversalDate,
    );

    const originalLines = await tx
      .select()
      .from(journalEntryLines)
      .where(eq(journalEntryLines.journalEntryId, original.id))
      .orderBy(asc(journalEntryLines.lineNo));

    if (originalLines.length < 2) {
      throw new UnprocessableEntityException(
        'Cannot reverse journal entry with fewer than 2 lines',
      );
    }

    // Extra (base-currency) correction lines: must be individually valid and balance among
    // themselves so the contra stays balanced.
    const extraLines = (params.extraLines ?? []).filter(
      (l) => toDecimal(l.debit).gt(0) || toDecimal(l.credit).gt(0),
    );
    let extraDebit = toDecimal(0);
    let extraCredit = toDecimal(0);
    for (const l of extraLines) {
      const d = toDecimal(l.debit);
      const c = toDecimal(l.credit);
      if (d.lt(0) || c.lt(0) || (d.gt(0) && c.gt(0))) {
        throw new UnprocessableEntityException(
          'Reversal correction lines must carry either a positive debit or a positive credit',
        );
      }
      extraDebit = extraDebit.plus(d);
      extraCredit = extraCredit.plus(c);
    }
    if (!extraDebit.equals(extraCredit)) {
      throw new UnprocessableEntityException(
        `Reversal correction lines are unbalanced: debit=${roundMoney(extraDebit)}, credit=${roundMoney(extraCredit)}`,
      );
    }
    let baseCurrencyCode = '';
    if (extraLines.length > 0) {
      const [company] = await tx
        .select({ baseCurrencyCode: companies.baseCurrencyCode })
        .from(companies)
        .where(eq(companies.id, params.companyId))
        .limit(1);
      if (!company) {
        throw new NotFoundException(`Company '${params.companyId}' not found`);
      }
      baseCurrencyCode = company.baseCurrencyCode;
    }

    const contraId = randomUUID();
    await this.sequenceService.ensureSequenceForDate(tx, {
      companyId: params.companyId,
      branchId: original.branch_id,
      docType: 'JE',
      date: reversalDate,
    });
    const { formattedNumber } = await this.sequenceService.nextValue(tx, {
      companyId: params.companyId,
      branchId: original.branch_id,
      docType: 'JE',
      date: reversalDate,
    });

    const reversalMemo = params.reason
      ? `Reversal of ${original.entry_number}: ${params.reason}`
      : `Reversal of ${original.entry_number}`;

    const [contraEntry] = await tx
      .insert(journalEntries)
      .values({
        id: contraId,
        companyId: params.companyId,
        branchId: original.branch_id,
        fiscalPeriodId: period.id,
        entryNumber: formattedNumber,
        postingDate: reversalDate,
        sourceModule: original.source_module,
        sourceDocType: 'JOURNAL_REVERSAL',
        sourceDocId: original.id,
        sourceDocNumber: original.entry_number,
        memo: reversalMemo,
        status: 'POSTED',
        reversalOfEntryId: original.id,
        totalDebit: roundMoney(
          toDecimal(original.total_credit).plus(extraDebit),
        ),
        totalCredit: roundMoney(
          toDecimal(original.total_debit).plus(extraCredit),
        ),
        customData: {},
        postedByUserId: params.actorUserId,
      })
      .returning();

    if (!contraEntry) {
      throw new Error('Failed to create contra reversal journal entry');
    }

    const contraLines = await tx
      .insert(journalEntryLines)
      .values([
        ...originalLines.map((origLine, idx) => ({
          journalEntryId: contraEntry.id,
          lineNo: idx + 1,
          accountId: origLine.accountId,
          partnerId: origLine.partnerId,
          costCenterCode: origLine.costCenterCode,
          description: origLine.description
            ? `Reversal: ${origLine.description}`
            : `Reversal of ${original.entry_number}`,
          currencyCode: origLine.currencyCode,
          exchangeRate: origLine.exchangeRate,
          debit: origLine.credit,
          credit: origLine.debit,
          baseDebit: origLine.baseCredit,
          baseCredit: origLine.baseDebit,
        })),
        ...extraLines.map((l, idx) => {
          const debit = roundMoney(l.debit);
          const credit = roundMoney(l.credit);
          return {
            journalEntryId: contraEntry.id,
            lineNo: originalLines.length + idx + 1,
            accountId: l.accountId,
            partnerId: null,
            costCenterCode: null,
            description:
              l.description ??
              `Reversal correction of ${original.entry_number}`,
            currencyCode: baseCurrencyCode,
            exchangeRate: '1.000000',
            debit,
            credit,
            baseDebit: debit,
            baseCredit: credit,
          };
        }),
      ])
      .returning();

    // Update ONLY status & reversedByEntryId on original entry (append-only invariant)
    await tx
      .update(journalEntries)
      .set({
        status: 'REVERSED',
        reversedByEntryId: contraEntry.id,
      })
      .where(eq(journalEntries.id, original.id));

    await this.auditService.log(tx, {
      companyId: params.companyId,
      branchId: original.branch_id,
      actorUserId: params.actorUserId,
      entityType: 'JOURNAL_ENTRY',
      entityId: original.id,
      action: 'REVERSE',
      beforeData: { status: 'POSTED' },
      afterData: {
        status: 'REVERSED',
        reversedByEntryId: contraEntry.id,
        contraEntryNumber: contraEntry.entryNumber,
        reason: params.reason ?? null,
      },
      correlationId: params.correlationId ?? null,
      ipAddress: params.ipAddress ?? null,
    });

    return {
      ...contraEntry,
      contraEntryId: contraEntry.id,
      lines: contraLines,
    };
  }

  // =========================================================================
  // Endpoint Helpers (List / Get / Create Manual / Reverse)
  // =========================================================================

  async listJournals(ctx: RequestContextData, query: ListJournalsQueryDto) {
    const conditions: SqlCondition[] = [
      eq(journalEntries.companyId, ctx.companyId),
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
      conditions.push(inArray(journalEntries.branchId, allowed));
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
      conditions.push(inArray(journalEntries.branchId, allowed));
      conditions.push(eq(journalEntries.postedByUserId, ctx.userId));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(journalEntries.branchId, query.branchId));
    }
    if (query.status) {
      conditions.push(eq(journalEntries.status, query.status));
    }
    const from = query.from ?? query.fromDate;
    const to = query.to ?? query.toDate;
    if (from) {
      conditions.push(gte(journalEntries.postingDate, from));
    }
    if (to) {
      conditions.push(lte(journalEntries.postingDate, to));
    }
    if (query.sourceModule) {
      conditions.push(eq(journalEntries.sourceModule, query.sourceModule));
    }
    if (query.sourceDocType) {
      conditions.push(eq(journalEntries.sourceDocType, query.sourceDocType));
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [countRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(journalEntries)
      .where(whereClause);

    const rows = await this.db
      .select()
      .from(journalEntries)
      .where(whereClause)
      .orderBy(desc(journalEntries.postingDate), desc(journalEntries.createdAt))
      .limit(query.pageSize)
      .offset(offset);

    return {
      items: rows,
      total: Number(countRow?.count ?? rows.length),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getJournalById(ctx: RequestContextData, id: string) {
    const [entry] = await this.db
      .select()
      .from(journalEntries)
      .where(
        and(eq(journalEntries.id, id), eq(journalEntries.companyId, ctx.companyId)),
      )
      .limit(1);

    if (!entry) {
      throw new NotFoundException('Journal entry not found');
    }

    assertRecordScope(ctx, {
      companyId: entry.companyId,
      branchId: entry.branchId,
      createdByUserId: entry.postedByUserId,
    });

    const lines = await this.db
      .select()
      .from(journalEntryLines)
      .where(eq(journalEntryLines.journalEntryId, entry.id))
      .orderBy(asc(journalEntryLines.lineNo));

    return {
      ...entry,
      lines,
    };
  }

  async createManualJournal(
    ctx: RequestContextData,
    dto: CreateManualJournalDto,
  ) {
    const requestedBranch = dto.branchId ?? ctx.activeBranchId ?? ctx.branchId;
    if (requestedBranch) {
      assertBranchAccess(ctx, requestedBranch);
    } else if (
      ctx.effectiveScope === 'BRANCH' ||
      ctx.effectiveScope === 'OWN'
    ) {
      assertBranchAccess(ctx, null);
    }

    return withTransaction(this.db, async (tx) => {
      await this.assertControlAccountsAllowed(
        tx,
        ctx,
        dto.lines.map((l) => l.accountId),
      );
      // Provenance is server-owned: the client cannot claim another module's documents
      // (sourceModule/sourceDocType/sourceDocId/sourceDocNumber from the body are ignored).
      return this.postEntry(tx, {
        companyId: ctx.companyId,
        branchId: requestedBranch,
        postingDate: dto.postingDate,
        sourceModule: MANUAL_JOURNAL_SOURCE_MODULE,
        sourceDocType: MANUAL_JOURNAL_SOURCE_DOC_TYPE,
        memo: dto.memo ?? null,
        customData: dto.customData,
        postedByUserId: ctx.userId,
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
        lines: dto.lines.map((line) => ({
          accountId: line.accountId,
          partnerId: line.partnerId ?? null,
          costCenterCode: line.costCenterCode ?? null,
          description: line.description ?? null,
          currencyCode: line.currencyCode,
          exchangeRate: line.exchangeRate,
          debit: line.debit,
          credit: line.credit,
        })),
      });
    });
  }

  private async assertControlAccountsAllowed(
    tx: ErpTransaction,
    ctx: RequestContextData,
    accountIds: readonly string[],
  ): Promise<void> {
    if (
      hasPermission(
        ctx.permissions,
        CORE_PERMISSIONS.accounting.journalPostControl,
      )
    ) {
      return;
    }
    const distinctIds = Array.from(new Set(accountIds));
    if (distinctIds.length === 0) {
      return;
    }
    const rows = await tx
      .select({
        code: accounts.code,
        subType: accounts.subType,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, ctx.companyId),
          inArray(accounts.id, distinctIds),
        ),
      );
    const blocked = rows.filter(
      (a) => a.subType && CONTROL_ACCOUNT_SUB_TYPES.includes(a.subType),
    );
    if (blocked.length > 0) {
      throw new ForbiddenException(
        `Manual journals cannot post to control account(s) ${blocked
          .map((a) => a.code)
          .join(', ')} (${CORE_PERMISSIONS.accounting.journalPostControl} required); use the owning sub-ledger document`,
      );
    }
  }

  async reverseManualJournal(
    ctx: RequestContextData,
    entryId: string,
    dto: ReverseJournalDto,
  ) {
    const [existing] = await this.db
      .select({
        id: journalEntries.id,
        companyId: journalEntries.companyId,
        branchId: journalEntries.branchId,
        postedByUserId: journalEntries.postedByUserId,
        sourceModule: journalEntries.sourceModule,
        sourceDocType: journalEntries.sourceDocType,
      })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.id, entryId),
          eq(journalEntries.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Journal entry not found');
    }

    // Only journals created through the manual-journal endpoint may be reversed here. Entries
    // owned by a source document (invoice, bill, payment, stock voucher, vertical, ...) are
    // reversed through that document so its status, paid/credited amounts and stock stay in sync
    // with the ledger (R2 B2b).
    if (
      existing.sourceModule !== MANUAL_JOURNAL_SOURCE_MODULE ||
      existing.sourceDocType !== MANUAL_JOURNAL_SOURCE_DOC_TYPE
    ) {
      throw new ConflictException(
        `Journal entry belongs to ${existing.sourceModule}/${existing.sourceDocType}; reverse it via the source document`,
      );
    }

    assertRecordScope(ctx, {
      companyId: existing.companyId,
      branchId: existing.branchId,
      createdByUserId: existing.postedByUserId,
    });

    return withTransaction(this.db, async (tx) =>
      this.reverseEntry(tx, {
        companyId: ctx.companyId,
        entryId,
        actorUserId: ctx.userId,
        postingDate: dto.postingDate,
        reason: dto.reason,
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      }),
    );
  }
}
