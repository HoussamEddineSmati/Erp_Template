import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  and,
  asc,
  branches,
  companies,
  eq,
  fiscalPeriods,
  fiscalYears,
  gte,
  inArray,
  lte,
} from '@erp/database';
import type {
  CreateBranchDto,
  CreateCompanyDto,
  UpdateFiscalPeriodStatusDto,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { AuditService } from '../audit/audit.service';
import { STANDARD_DOC_TYPES, SequenceService } from '../sequences/sequences.service';

export interface CreateFiscalYearInput {
  companyId?: string;
  code: string;
  nameEn: string;
  nameAr: string;
  startDate: string;
  endDate: string;
  autoGenerateMonthlyPeriods: boolean;
}

function buildMonthlyPeriods(
  companyId: string,
  fiscalYearId: string,
  fyCode: string,
  startDateStr: string,
  endDateStr: string,
): Array<typeof fiscalPeriods.$inferInsert> {
  const start = new Date(`${startDateStr}T00:00:00.000Z`);
  const end = new Date(`${endDateStr}T00:00:00.000Z`);

  const periods: Array<typeof fiscalPeriods.$inferInsert> = [];
  let cursorYear = start.getUTCFullYear();
  let cursorMonth = start.getUTCMonth();
  let periodNumber = 1;

  while (true) {
    const monthStart = new Date(Date.UTC(cursorYear, cursorMonth, 1));
    if (monthStart > end) {
      break;
    }
    const monthEnd = new Date(Date.UTC(cursorYear, cursorMonth + 1, 0));

    const pStart = monthStart < start ? start : monthStart;
    const pEnd = monthEnd > end ? end : monthEnd;

    const pStartStr = pStart.toISOString().slice(0, 10);
    const pEndStr = pEnd.toISOString().slice(0, 10);
    const numPad = String(periodNumber).padStart(2, '0');

    periods.push({
      companyId,
      fiscalYearId,
      periodNumber,
      code: `${fyCode.slice(0, 26)}-P${numPad}`,
      nameEn: `Period ${numPad} (${fyCode})`,
      nameAr: `الفترة ${numPad} (${fyCode})`,
      startDate: pStartStr,
      endDate: pEndStr,
      status: 'OPEN',
    });

    periodNumber += 1;
    cursorMonth += 1;
    if (cursorMonth > 11) {
      cursorMonth = 0;
      cursorYear += 1;
    }
  }

  return periods;
}

@Injectable()
export class OrgService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
    private readonly sequenceService: SequenceService,
  ) {}

  /**
   * Idempotently provisions every standard document counter (docType x branch x calendar year)
   * for the given company so that a new fiscal year / branch never hits a "No document sequence
   * configured" failure on first use (R2 M7).
   */
  private async provisionStandardSequences(
    txOrDb: DbExecutor,
    companyId: string,
    branchIds: readonly string[],
    years: readonly number[],
  ): Promise<void> {
    for (const branchId of branchIds) {
      for (const fiscalYear of years) {
        for (const docType of STANDARD_DOC_TYPES) {
          await this.sequenceService.ensureSequence(txOrDb, {
            companyId,
            branchId,
            docType,
            fiscalYear,
            prefix: docType,
            padding: 5,
          });
        }
      }
    }
  }

  async listCompanies(ctx: RequestContextData) {
    if (ctx.effectiveScope === 'ALL') {
      return this.db.select().from(companies).orderBy(asc(companies.code));
    }
    return this.db
      .select()
      .from(companies)
      .where(eq(companies.id, ctx.companyId))
      .orderBy(asc(companies.code));
  }

  async createCompany(ctx: RequestContextData, dto: CreateCompanyDto) {
    if (ctx.effectiveScope !== 'ALL') {
      throw new ForbiddenException(
        'Only ALL-scoped administrators can create companies',
      );
    }

    const [existing] = await this.db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.code, dto.code))
      .limit(1);

    if (existing) {
      throw new ConflictException(`Company code '${dto.code}' already exists`);
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(companies)
        .values({
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          taxNumber: dto.taxNumber ?? null,
          commercialRegNo: dto.commercialRegNo ?? null,
          baseCurrencyCode: dto.baseCurrencyCode,
          addressEn: dto.addressEn ?? null,
          addressAr: dto.addressAr ?? null,
          phone: dto.phone ?? null,
          email: dto.email ?? null,
          allowNegativeStock: dto.allowNegativeStock,
          settings: dto.settings,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create company');
      }

      await this.auditService.log(tx, {
        companyId: created.id,
        branchId: null,
        actorUserId: ctx.userId,
        entityType: 'company',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          nameEn: created.nameEn,
          baseCurrencyCode: created.baseCurrencyCode,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async listBranches(ctx: RequestContextData) {
    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowedBranchIds =
        ctx.allowedBranchIds ??
        (ctx.activeBranchId ? [ctx.activeBranchId] : []);
      if (allowedBranchIds.length === 0) {
        return [];
      }
      return this.db
        .select()
        .from(branches)
        .where(
          and(
            eq(branches.companyId, ctx.companyId),
            inArray(branches.id, allowedBranchIds),
          ),
        )
        .orderBy(asc(branches.code));
    }

    return this.db
      .select()
      .from(branches)
      .where(eq(branches.companyId, ctx.companyId))
      .orderBy(asc(branches.code));
  }

  async createBranch(ctx: RequestContextData, dto: CreateBranchDto) {
    const targetCompanyId = dto.companyId ?? ctx.companyId;
    if (targetCompanyId !== ctx.companyId && ctx.effectiveScope !== 'ALL') {
      throw new ForbiddenException('Cannot create branch for another company');
    }

    const [company] = await this.db
      .select({ id: companies.id })
      .from(companies)
      .where(eq(companies.id, targetCompanyId))
      .limit(1);

    if (!company) {
      throw new NotFoundException(`Company '${targetCompanyId}' does not exist`);
    }

    const [existing] = await this.db
      .select({ id: branches.id })
      .from(branches)
      .where(
        and(
          eq(branches.companyId, targetCompanyId),
          eq(branches.code, dto.code),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Branch code '${dto.code}' already exists for company`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(branches)
        .values({
          companyId: targetCompanyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          isHeadquarters: dto.isHeadquarters,
          addressEn: dto.addressEn ?? null,
          addressAr: dto.addressAr ?? null,
          phone: dto.phone ?? null,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create branch');
      }

      await this.auditService.log(tx, {
        companyId: targetCompanyId,
        branchId: created.id,
        actorUserId: ctx.userId,
        entityType: 'branch',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          nameEn: created.nameEn,
          companyId: targetCompanyId,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      const existingYears = await tx
        .select({
          startDate: fiscalYears.startDate,
          endDate: fiscalYears.endDate,
        })
        .from(fiscalYears)
        .where(eq(fiscalYears.companyId, targetCompanyId));
      const years = new Set<number>();
      for (const fy of existingYears) {
        for (
          let y = Number(fy.startDate.slice(0, 4));
          y <= Number(fy.endDate.slice(0, 4));
          y += 1
        ) {
          years.add(y);
        }
      }
      await this.provisionStandardSequences(
        tx,
        targetCompanyId,
        [created.id],
        Array.from(years).sort(),
      );

      return created;
    });
  }

  async listFiscalYears(ctx: RequestContextData) {
    return this.db
      .select()
      .from(fiscalYears)
      .where(eq(fiscalYears.companyId, ctx.companyId))
      .orderBy(asc(fiscalYears.startDate));
  }

  async createFiscalYear(ctx: RequestContextData, input: CreateFiscalYearInput) {
    if (input.companyId && input.companyId !== ctx.companyId) {
      throw new ForbiddenException(
        'Cannot create fiscal year for another company',
      );
    }

    const [overlap] = await this.db
      .select({ id: fiscalYears.id, code: fiscalYears.code })
      .from(fiscalYears)
      .where(
        and(
          eq(fiscalYears.companyId, ctx.companyId),
          lte(fiscalYears.startDate, input.endDate),
          gte(fiscalYears.endDate, input.startDate),
        ),
      )
      .limit(1);

    if (overlap) {
      throw new ConflictException(
        `Fiscal year date range overlaps with existing fiscal year '${overlap.code}'`,
      );
    }

    const [dupCode] = await this.db
      .select({ id: fiscalYears.id })
      .from(fiscalYears)
      .where(
        and(
          eq(fiscalYears.companyId, ctx.companyId),
          eq(fiscalYears.code, input.code),
        ),
      )
      .limit(1);

    if (dupCode) {
      throw new ConflictException(
        `Fiscal year code '${input.code}' already exists`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [fy] = await tx
        .insert(fiscalYears)
        .values({
          companyId: ctx.companyId,
          code: input.code,
          nameEn: input.nameEn,
          nameAr: input.nameAr,
          startDate: input.startDate,
          endDate: input.endDate,
        })
        .returning();

      if (!fy) {
        throw new Error('Failed to create fiscal year');
      }

      let generatedPeriods: Array<typeof fiscalPeriods.$inferSelect> = [];
      if (input.autoGenerateMonthlyPeriods) {
        const periodRows = buildMonthlyPeriods(
          ctx.companyId,
          fy.id,
          fy.code,
          input.startDate,
          input.endDate,
        );
        if (periodRows.length > 0) {
          generatedPeriods = await tx
            .insert(fiscalPeriods)
            .values(periodRows)
            .returning();
        }
      }

      const companyBranches = await tx
        .select({ id: branches.id })
        .from(branches)
        .where(eq(branches.companyId, ctx.companyId));
      const fyYears: number[] = [];
      for (
        let y = Number(input.startDate.slice(0, 4));
        y <= Number(input.endDate.slice(0, 4));
        y += 1
      ) {
        fyYears.push(y);
      }
      await this.provisionStandardSequences(
        tx,
        ctx.companyId,
        companyBranches.map((b) => b.id),
        fyYears,
      );

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'fiscal_year',
        entityId: fy.id,
        action: 'CREATE',
        afterData: {
          code: fy.code,
          startDate: fy.startDate,
          endDate: fy.endDate,
          periodCount: generatedPeriods.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...fy,
        periods: generatedPeriods,
      };
    });
  }

  async listFiscalPeriods(ctx: RequestContextData, fiscalYearId?: string) {
    if (fiscalYearId) {
      return this.db
        .select()
        .from(fiscalPeriods)
        .where(
          and(
            eq(fiscalPeriods.companyId, ctx.companyId),
            eq(fiscalPeriods.fiscalYearId, fiscalYearId),
          ),
        )
        .orderBy(asc(fiscalPeriods.startDate));
    }

    return this.db
      .select()
      .from(fiscalPeriods)
      .where(eq(fiscalPeriods.companyId, ctx.companyId))
      .orderBy(asc(fiscalPeriods.startDate));
  }

  async updateFiscalPeriodStatus(
    ctx: RequestContextData,
    periodId: string,
    status: UpdateFiscalPeriodStatusDto['status'],
  ) {
    return withTransaction(this.db, async (tx) => {
      // FOR UPDATE conflicts with the FOR SHARE every posting transaction takes in
      // requireOpenFiscalPeriod: a close waits for in-flight postings to commit, and any
      // posting that starts afterwards re-reads the new status (R2 M6).
      const [existing] = await tx
        .select()
        .from(fiscalPeriods)
        .where(
          and(
            eq(fiscalPeriods.id, periodId),
            eq(fiscalPeriods.companyId, ctx.companyId),
          ),
        )
        .limit(1)
        .for('update');

      if (!existing) {
        throw new NotFoundException('Fiscal period not found');
      }

      if (existing.status === 'LOCKED' && status !== 'LOCKED') {
        throw new UnprocessableEntityException(
          'A LOCKED fiscal period cannot be reopened or unlocked',
        );
      }

      const [updated] = await tx
        .update(fiscalPeriods)
        .set({
          status,
          updatedAt: new Date(),
        })
        .where(eq(fiscalPeriods.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'fiscal_period',
        entityId: existing.id,
        action: 'UPDATE_STATUS',
        beforeData: { status: existing.status },
        afterData: { status },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }

  /**
   * Posting gate. Resolves the fiscal period covering `postingDate`, requires it to be OPEN and
   * pins the row with FOR SHARE for the rest of the caller's transaction so a concurrent
   * CLOSE/LOCK (FOR UPDATE in updateFiscalPeriodStatus) cannot commit between this gate and the
   * ledger insert (R2 M6). Callers MUST pass their transaction handle; with a bare db handle the
   * lock is released immediately and the gate degrades to a plain read.
   */
  async requireOpenFiscalPeriod(
    txOrDb: DbExecutor,
    companyId: string,
    postingDate: string,
  ): Promise<typeof fiscalPeriods.$inferSelect> {
    return this.loadOpenFiscalPeriod(txOrDb, companyId, postingDate, true);
  }

  /** Read-only variant (no row lock) used by the resolve endpoint. */
  async resolveOpenFiscalPeriod(
    txOrDb: DbExecutor,
    companyId: string,
    postingDate: string,
  ): Promise<typeof fiscalPeriods.$inferSelect> {
    return this.loadOpenFiscalPeriod(txOrDb, companyId, postingDate, false);
  }

  private async loadOpenFiscalPeriod(
    txOrDb: DbExecutor,
    companyId: string,
    postingDate: string,
    lockShared: boolean,
  ): Promise<typeof fiscalPeriods.$inferSelect> {
    const query = txOrDb
      .select()
      .from(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.companyId, companyId),
          lte(fiscalPeriods.startDate, postingDate),
          gte(fiscalPeriods.endDate, postingDate),
        ),
      )
      .limit(1);
    const [period] = lockShared ? await query.for('share') : await query;

    if (!period) {
      throw new UnprocessableEntityException(
        `No fiscal period covers posting date '${postingDate}'`,
      );
    }

    if (period.status !== 'OPEN') {
      throw new UnprocessableEntityException(
        `Fiscal period '${period.code}' is '${period.status}' and does not allow posting`,
      );
    }

    return period;
  }
}
