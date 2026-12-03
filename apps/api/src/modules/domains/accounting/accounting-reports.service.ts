import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  accounts,
  and,
  asc,
  eq,
  gte,
  inArray,
  journalEntries,
  journalEntryLines,
  lt,
  lte,
} from '@erp/database';
import { ErpDecimal, roundMoney, toDecimal } from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import type {
  GeneralLedgerQueryDto,
  TrialBalanceQueryDto,
} from './accounting.dto';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

function resolveAllowedBranchIds(ctx: RequestContextData): string[] {
  return (
    ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : [])
  );
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  isGroup: boolean;
  debit: string;
  credit: string;
  netBalance: string;
}

export interface GeneralLedgerEntryRow {
  journalEntryId: string;
  entryNumber: string;
  postingDate: string;
  sourceModule: string;
  sourceDocType: string;
  sourceDocNumber: string;
  memo: string | null;
  status: string;
  lineNo: number;
  partnerId: string | null;
  description: string | null;
  currencyCode: string;
  exchangeRate: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
  runningBalance: string;
}

@Injectable()
export class AccountingReportsService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: ErpDatabase) {}

  async getTrialBalance(ctx: RequestContextData, query: TrialBalanceQueryDto) {
    const from = query.from ?? query.fromDate;
    const to = query.to ?? query.toDate;

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
    }

    const accountRows = await this.db
      .select()
      .from(accounts)
      .where(eq(accounts.companyId, ctx.companyId))
      .orderBy(asc(accounts.code));

    const entryConds: SqlCondition[] = [
      eq(journalEntries.companyId, ctx.companyId),
    ];

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          from: from ?? null,
          to: to ?? null,
          branchId: query.branchId ?? null,
          totalDebit: '0.0000',
          totalCredit: '0.0000',
          rows: [] as TrialBalanceRow[],
        };
      }
      entryConds.push(inArray(journalEntries.branchId, allowed));
      if (ctx.effectiveScope === 'OWN') {
        entryConds.push(eq(journalEntries.postedByUserId, ctx.userId));
      }
    }

    if (query.branchId) {
      entryConds.push(eq(journalEntries.branchId, query.branchId));
    }
    if (from) {
      entryConds.push(gte(journalEntries.postingDate, from));
    }
    if (to) {
      entryConds.push(lte(journalEntries.postingDate, to));
    }

    const rawLines = await this.db
      .select({
        accountId: journalEntryLines.accountId,
        baseDebit: journalEntryLines.baseDebit,
        baseCredit: journalEntryLines.baseCredit,
      })
      .from(journalEntryLines)
      .innerJoin(
        journalEntries,
        eq(journalEntryLines.journalEntryId, journalEntries.id),
      )
      .where(and(...entryConds));

    const totalsByAccount = new Map<
      string,
      { debit: InstanceType<typeof ErpDecimal>; credit: InstanceType<typeof ErpDecimal> }
    >();

    for (const line of rawLines) {
      let bucket = totalsByAccount.get(line.accountId);
      if (!bucket) {
        bucket = { debit: new ErpDecimal(0), credit: new ErpDecimal(0) };
        totalsByAccount.set(line.accountId, bucket);
      }
      bucket.debit = bucket.debit.plus(toDecimal(line.baseDebit));
      bucket.credit = bucket.credit.plus(toDecimal(line.baseCredit));
    }

    let grandDebit = new ErpDecimal(0);
    let grandCredit = new ErpDecimal(0);
    const rows: TrialBalanceRow[] = [];

    for (const acc of accountRows) {
      const bucket = totalsByAccount.get(acc.id);
      const dAccDebit = bucket?.debit ?? new ErpDecimal(0);
      const dAccCredit = bucket?.credit ?? new ErpDecimal(0);

      if (
        !query.includeZeroBalances &&
        dAccDebit.isZero() &&
        dAccCredit.isZero()
      ) {
        continue;
      }

      const net =
        acc.normalBalance === 'DEBIT'
          ? dAccDebit.minus(dAccCredit)
          : dAccCredit.minus(dAccDebit);

      grandDebit = grandDebit.plus(dAccDebit);
      grandCredit = grandCredit.plus(dAccCredit);

      rows.push({
        accountId: acc.id,
        code: acc.code,
        nameEn: acc.nameEn,
        nameAr: acc.nameAr,
        accountType: acc.accountType,
        normalBalance: acc.normalBalance,
        isGroup: acc.isGroup,
        debit: roundMoney(dAccDebit),
        credit: roundMoney(dAccCredit),
        netBalance: roundMoney(net),
      });
    }

    return {
      from: from ?? null,
      to: to ?? null,
      branchId: query.branchId ?? null,
      totalDebit: roundMoney(grandDebit),
      totalCredit: roundMoney(grandCredit),
      rows,
    };
  }

  async getGeneralLedger(
    ctx: RequestContextData,
    query: GeneralLedgerQueryDto,
  ) {
    const from = query.from ?? query.fromDate;
    const to = query.to ?? query.toDate;

    const [account] = await this.db
      .select()
      .from(accounts)
      .where(
        and(
          eq(accounts.id, query.accountId),
          eq(accounts.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!account) {
      throw new NotFoundException(
        `Account '${query.accountId}' not found in active company`,
      );
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
    }

    const baseConds: SqlCondition[] = [
      eq(journalEntries.companyId, ctx.companyId),
      eq(journalEntryLines.accountId, account.id),
    ];

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed = resolveAllowedBranchIds(ctx);
      if (allowed.length === 0) {
        return {
          account,
          partnerId: query.partnerId ?? null,
          from: from ?? null,
          to: to ?? null,
          branchId: query.branchId ?? null,
          openingBalance: '0.0000',
          totalDebit: '0.0000',
          totalCredit: '0.0000',
          periodDebit: '0.0000',
          periodCredit: '0.0000',
          closingBalance: '0.0000',
          entries: [] as GeneralLedgerEntryRow[],
        };
      }
      baseConds.push(inArray(journalEntries.branchId, allowed));
      if (ctx.effectiveScope === 'OWN') {
        baseConds.push(eq(journalEntries.postedByUserId, ctx.userId));
      }
    }

    if (query.branchId) {
      baseConds.push(eq(journalEntries.branchId, query.branchId));
    }
    if (query.partnerId) {
      baseConds.push(eq(journalEntryLines.partnerId, query.partnerId));
    }

    let dRunning = new ErpDecimal(0);
    if (from) {
      const openingLines = await this.db
        .select({
          baseDebit: journalEntryLines.baseDebit,
          baseCredit: journalEntryLines.baseCredit,
        })
        .from(journalEntryLines)
        .innerJoin(
          journalEntries,
          eq(journalEntryLines.journalEntryId, journalEntries.id),
        )
        .where(and(...baseConds, lt(journalEntries.postingDate, from)));

      for (const line of openingLines) {
        const dD = toDecimal(line.baseDebit);
        const dC = toDecimal(line.baseCredit);
        dRunning =
          account.normalBalance === 'DEBIT'
            ? dRunning.plus(dD).minus(dC)
            : dRunning.plus(dC).minus(dD);
      }
    }
    const openingBalance = roundMoney(dRunning);

    const periodConds: SqlCondition[] = [...baseConds];
    if (from) {
      periodConds.push(gte(journalEntries.postingDate, from));
    }
    if (to) {
      periodConds.push(lte(journalEntries.postingDate, to));
    }

    const periodLines = await this.db
      .select({
        journalEntryId: journalEntries.id,
        entryNumber: journalEntries.entryNumber,
        postingDate: journalEntries.postingDate,
        sourceModule: journalEntries.sourceModule,
        sourceDocType: journalEntries.sourceDocType,
        sourceDocNumber: journalEntries.sourceDocNumber,
        memo: journalEntries.memo,
        status: journalEntries.status,
        lineNo: journalEntryLines.lineNo,
        partnerId: journalEntryLines.partnerId,
        description: journalEntryLines.description,
        currencyCode: journalEntryLines.currencyCode,
        exchangeRate: journalEntryLines.exchangeRate,
        debit: journalEntryLines.debit,
        credit: journalEntryLines.credit,
        baseDebit: journalEntryLines.baseDebit,
        baseCredit: journalEntryLines.baseCredit,
      })
      .from(journalEntryLines)
      .innerJoin(
        journalEntries,
        eq(journalEntryLines.journalEntryId, journalEntries.id),
      )
      .where(and(...periodConds))
      .orderBy(
        asc(journalEntries.postingDate),
        asc(journalEntries.createdAt),
        asc(journalEntryLines.lineNo),
      );

    let dPeriodDebit = new ErpDecimal(0);
    let dPeriodCredit = new ErpDecimal(0);
    const entries: GeneralLedgerEntryRow[] = [];

    for (const row of periodLines) {
      const dD = toDecimal(row.baseDebit);
      const dC = toDecimal(row.baseCredit);
      dPeriodDebit = dPeriodDebit.plus(dD);
      dPeriodCredit = dPeriodCredit.plus(dC);
      dRunning =
        account.normalBalance === 'DEBIT'
          ? dRunning.plus(dD).minus(dC)
          : dRunning.plus(dC).minus(dD);

      entries.push({
        journalEntryId: row.journalEntryId,
        entryNumber: row.entryNumber,
        postingDate: row.postingDate,
        sourceModule: row.sourceModule,
        sourceDocType: row.sourceDocType,
        sourceDocNumber: row.sourceDocNumber,
        memo: row.memo,
        status: row.status,
        lineNo: row.lineNo,
        partnerId: row.partnerId,
        description: row.description,
        currencyCode: row.currencyCode,
        exchangeRate: row.exchangeRate,
        debit: roundMoney(row.debit),
        credit: roundMoney(row.credit),
        baseDebit: roundMoney(dD),
        baseCredit: roundMoney(dC),
        runningBalance: roundMoney(dRunning),
      });
    }

    const totalDebit = roundMoney(dPeriodDebit);
    const totalCredit = roundMoney(dPeriodCredit);
    const closingBalance = roundMoney(dRunning);

    return {
      account,
      partnerId: query.partnerId ?? null,
      from: from ?? null,
      to: to ?? null,
      branchId: query.branchId ?? null,
      openingBalance,
      totalDebit,
      totalCredit,
      periodDebit: totalDebit,
      periodCredit: totalCredit,
      closingBalance,
      entries,
    };
  }
}
