import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  asc,
  branches,
  documentSequences,
  eq,
  inArray,
  sql,
} from '@erp/database';
import { isoDateSchema } from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  type ErpTransaction,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { AuditService } from '../audit/audit.service';

export interface NextSequenceInput {
  companyId: string;
  branchId: string;
  docType: string;
  date: string;
}

export interface NextSequenceResult {
  formattedNumber: string;
  fiscalYear: number;
  seqNumber: number;
}

export interface CreateSequenceInput {
  companyId?: string;
  branchId: string;
  docType: string;
  fiscalYear: number;
  prefix: string;
  nextNumber: number;
  padding: number;
}

export interface EnsureSequenceInput {
  companyId: string;
  branchId: string;
  docType: string;
  fiscalYear: number;
  prefix?: string;
  padding?: number;
}

interface LockedSequenceRow {
  id: string;
  prefix: string;
  next_number: number;
  padding: number;
}

/**
 * Every gapless counter the platform consumes, per (branch, fiscal year). Provisioned by the seed,
 * by createFiscalYear/createBranch and lazily by ensureSequenceForDate. STKR is the dedicated
 * series for stock reversal vouchers (R2 M1): reversals must never consume the original
 * document's series.
 */
export const STANDARD_DOC_TYPES = [
  'SQ',
  'SO',
  'DN',
  'SINV',
  'SCN',
  'PO',
  'GRN',
  'BILL',
  'BDN',
  'PAY',
  'JE',
  'STKA',
  'STKT',
  'STKR',
  'JOB',
] as const;

const DOC_TYPE_ALIASES: Record<string, string> = {
  SALES_QUOTATION: 'SQ',
  SALES_ORDER: 'SO',
  DELIVERY_NOTE: 'DN',
  SALES_INVOICE: 'SINV',
  CREDIT_NOTE: 'SCN',
  SALES_CREDIT_NOTE: 'SCN',
  PURCHASE_ORDER: 'PO',
  GOODS_RECEIPT: 'GRN',
  SUPPLIER_BILL: 'BILL',
  DEBIT_NOTE: 'BDN',
  PURCHASE_DEBIT_NOTE: 'BDN',
  PAYMENT_ENTRY: 'PAY',
  JOURNAL_ENTRY: 'JE',
  STOCK_ADJUSTMENT: 'STKA',
  STOCK_TRANSFER: 'STKT',
  JOB_ORDER: 'JOB',
};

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

@Injectable()
export class SequenceService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  private async lockSequenceRow(
    tx: ErpTransaction,
    companyId: string,
    branchId: string,
    docType: string,
    fiscalYear: number,
  ): Promise<LockedSequenceRow | undefined> {
    const res = await tx.execute(
      sql`SELECT id, prefix, next_number, padding
          FROM document_sequences
          WHERE company_id = ${companyId}
            AND branch_id = ${branchId}
            AND doc_type = ${docType}
            AND fiscal_year = ${fiscalYear}
          FOR UPDATE`,
    );
    const rows = extractRows<LockedSequenceRow>(res);
    return rows[0];
  }

  async nextValue(
    tx: ErpTransaction,
    input: NextSequenceInput,
  ): Promise<NextSequenceResult> {
    const parsedDate = isoDateSchema.safeParse(input.date);
    if (!parsedDate.success) {
      throw new BadRequestException(
        `Invalid sequence date '${input.date}': must be YYYY-MM-DD`,
      );
    }

    const fiscalYear = Number(parsedDate.data.slice(0, 4));
    const normalizedDocType = input.docType.trim();
    if (!normalizedDocType) {
      throw new BadRequestException('docType is required');
    }

    let seqRow = await this.lockSequenceRow(
      tx,
      input.companyId,
      input.branchId,
      normalizedDocType,
      fiscalYear,
    );

    if (!seqRow) {
      const alias = DOC_TYPE_ALIASES[normalizedDocType.toUpperCase()];
      if (alias && alias !== normalizedDocType) {
        seqRow = await this.lockSequenceRow(
          tx,
          input.companyId,
          input.branchId,
          alias,
          fiscalYear,
        );
      }
    }

    if (!seqRow) {
      throw new NotFoundException(
        `No document sequence configured for docType='${normalizedDocType}', branch='${input.branchId}', fiscalYear=${fiscalYear}`,
      );
    }

    const [branch] = await tx
      .select({ id: branches.id, code: branches.code })
      .from(branches)
      .where(
        and(
          eq(branches.id, input.branchId),
          eq(branches.companyId, input.companyId),
        ),
      )
      .limit(1);

    if (!branch) {
      throw new NotFoundException(
        `Branch '${input.branchId}' not found in company '${input.companyId}'`,
      );
    }

    const seqNumber = Number(seqRow.next_number);
    const padding = Number(seqRow.padding);

    await tx
      .update(documentSequences)
      .set({
        nextNumber: seqNumber + 1,
        updatedAt: new Date(),
      })
      .where(eq(documentSequences.id, seqRow.id));

    const formattedNumber = `${seqRow.prefix}-${branch.code}-${fiscalYear}-${String(seqNumber).padStart(padding, '0')}`;

    return {
      formattedNumber,
      fiscalYear,
      seqNumber,
    };
  }

  async ensureSequence(
    txOrDb: DbExecutor,
    input: EnsureSequenceInput,
  ): Promise<void> {
    const normalizedDocType = input.docType.trim().toUpperCase();
    if (!normalizedDocType) {
      throw new BadRequestException('docType is required');
    }
    const prefix = (input.prefix ?? normalizedDocType).trim();
    const padding = input.padding ?? 5;

    // Plain (non-locking) existence probe first. `INSERT ... ON CONFLICT DO NOTHING` on an
    // existing key WAITS for any in-flight transaction that has updated that counter row, which
    // turns "provision before use" into a lock-order cycle against nextValue() (observed as a
    // 40P01 deadlock between concurrent reversals). The probe never blocks; the insert only runs
    // for a genuinely missing counter.
    const [existing] = await txOrDb
      .select({ id: documentSequences.id })
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.companyId, input.companyId),
          eq(documentSequences.branchId, input.branchId),
          eq(documentSequences.docType, normalizedDocType),
          eq(documentSequences.fiscalYear, input.fiscalYear),
        ),
      )
      .limit(1);
    if (existing) {
      return;
    }

    await txOrDb
      .insert(documentSequences)
      .values({
        companyId: input.companyId,
        branchId: input.branchId,
        docType: normalizedDocType,
        fiscalYear: input.fiscalYear,
        prefix,
        nextNumber: 1,
        padding,
      })
      .onConflictDoNothing();
  }

  /**
   * Idempotently provisions the (branch, docType, calendar year of `date`) counter so a posting in
   * a year that has no counter yet (year rollover) does not fail with 404 (R2 M7).
   */
  async ensureSequenceForDate(
    txOrDb: DbExecutor,
    input: { companyId: string; branchId: string; docType: string; date: string },
  ): Promise<void> {
    const parsedDate = isoDateSchema.safeParse(input.date);
    if (!parsedDate.success) {
      throw new BadRequestException(
        `Invalid sequence date '${input.date}': must be YYYY-MM-DD`,
      );
    }
    await this.ensureSequence(txOrDb, {
      companyId: input.companyId,
      branchId: input.branchId,
      docType: input.docType,
      fiscalYear: Number(parsedDate.data.slice(0, 4)),
    });
  }

  async listSequences(ctx: RequestContextData, branchId?: string) {
    if (branchId) {
      assertBranchAccess(ctx, branchId);
      return this.db
        .select()
        .from(documentSequences)
        .where(
          and(
            eq(documentSequences.companyId, ctx.companyId),
            eq(documentSequences.branchId, branchId),
          ),
        )
        .orderBy(asc(documentSequences.docType), asc(documentSequences.fiscalYear));
    }

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      const allowed =
        ctx.allowedBranchIds ??
        (ctx.activeBranchId ? [ctx.activeBranchId] : []);
      if (allowed.length === 0) {
        return [];
      }
      return this.db
        .select()
        .from(documentSequences)
        .where(
          and(
            eq(documentSequences.companyId, ctx.companyId),
            inArray(documentSequences.branchId, allowed),
          ),
        )
        .orderBy(asc(documentSequences.docType), asc(documentSequences.fiscalYear));
    }

    return this.db
      .select()
      .from(documentSequences)
      .where(eq(documentSequences.companyId, ctx.companyId))
      .orderBy(asc(documentSequences.docType), asc(documentSequences.fiscalYear));
  }

  async createSequence(ctx: RequestContextData, input: CreateSequenceInput) {
    if (input.companyId && input.companyId !== ctx.companyId) {
      throw new ForbiddenException(
        'Cannot create sequence for another company',
      );
    }

    assertBranchAccess(ctx, input.branchId);

    const [branch] = await this.db
      .select({ id: branches.id })
      .from(branches)
      .where(
        and(
          eq(branches.id, input.branchId),
          eq(branches.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!branch) {
      throw new NotFoundException('Branch not found in active company');
    }

    const [existing] = await this.db
      .select({ id: documentSequences.id })
      .from(documentSequences)
      .where(
        and(
          eq(documentSequences.companyId, ctx.companyId),
          eq(documentSequences.branchId, input.branchId),
          eq(documentSequences.docType, input.docType),
          eq(documentSequences.fiscalYear, input.fiscalYear),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Sequence already exists for (${input.branchId}, ${input.docType}, ${input.fiscalYear})`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(documentSequences)
        .values({
          companyId: ctx.companyId,
          branchId: input.branchId,
          docType: input.docType,
          fiscalYear: input.fiscalYear,
          prefix: input.prefix,
          nextNumber: input.nextNumber,
          padding: input.padding,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create sequence');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: input.branchId,
        actorUserId: ctx.userId,
        entityType: 'document_sequence',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          docType: created.docType,
          fiscalYear: created.fiscalYear,
          prefix: created.prefix,
          padding: created.padding,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }
}
