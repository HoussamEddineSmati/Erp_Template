import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  type OnModuleInit,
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
  inArray,
  salesDocuments,
  sql,
  stockLedgerEntries,
} from '@erp/database';
import {
  type DecimalValue,
  type DocumentStatus,
  addMoney,
  roundMoney,
  roundQty,
  toDecimal,
  uuidSchema,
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
import {
  type PostJournalLineInput,
  PostingEngineService,
} from '../../domains/accounting/posting-engine.service';
import {
  StockLedgerService,
  type StockValueJournalLine,
} from '../../domains/inventory/stock-ledger.service';
import { WarehousesService } from '../../domains/inventory/warehouses.service';
import { MasterDataService } from '../../domains/master-data/master-data.service';
import type {
  CompleteJobOrderDto,
  CreateJobOrderBodyDto,
  ListJobOrdersQueryDto,
  ReverseJobOrderDto,
} from './sample-vertical.dto';
import { vSampleJobOrders, vSampleJobParts } from './sample-vertical.schema';

type SqlCondition = NonNullable<Parameters<typeof and>[number]>;

type JobOrderSelect = typeof vSampleJobOrders.$inferSelect;
type JobPartSelect = typeof vSampleJobParts.$inferSelect;

interface LockedJobOrderRow {
  id: string;
  company_id: string;
  branch_id: string;
  doc_number: string;
  partner_id: string;
  warehouse_id: string | null;
  title_en: string;
  title_ar: string;
  scheduled_date: string;
  completion_date: string | null;
  status: string;
  current_workflow_step: number;
  labor_fee: string;
  parts_cost: string;
  total_cost: string;
  journal_entry_id: string | null;
  notes: string | null;
  custom_data: Record<string, unknown>;
  created_by_user_id: string;
  posted_by_user_id: string | null;
  posted_at: Date | null;
  created_at: Date;
  updated_at: Date;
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

function mapLockedJobOrder(row: LockedJobOrderRow): JobOrderSelect {
  return {
    id: row.id,
    companyId: row.company_id,
    branchId: row.branch_id,
    docNumber: row.doc_number,
    partnerId: row.partner_id,
    warehouseId: row.warehouse_id,
    titleEn: row.title_en,
    titleAr: row.title_ar,
    scheduledDate: row.scheduled_date,
    completionDate: row.completion_date,
    status: row.status,
    currentWorkflowStep: Number(row.current_workflow_step),
    laborFee: row.labor_fee,
    partsCost: row.parts_cost,
    totalCost: row.total_cost,
    journalEntryId: row.journal_entry_id,
    notes: row.notes,
    customData: row.custom_data ?? {},
    createdByUserId: row.created_by_user_id,
    postedByUserId: row.posted_by_user_id,
    postedAt: row.posted_at,
    createdAt: row.created_at ?? new Date(),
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
export class SampleVerticalService implements OnModuleInit {
  private hookRegistered = false;
  private tablesEnsured = false;

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly masterDataService: MasterDataService,
    private readonly warehousesService: WarehousesService,
    private readonly stockLedgerService: StockLedgerService,
    private readonly postingEngineService: PostingEngineService,
    private readonly orgService: OrgService,
    private readonly sequenceService: SequenceService,
    private readonly workflowService: WorkflowService,
    private readonly customFieldsService: CustomFieldsService,
    private readonly auditService: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.registerWorkflowHooks();
    await this.ensureTables();
  }

  registerWorkflowHooks(): void {
    if (this.hookRegistered) {
      return;
    }
    this.hookRegistered = true;

    this.workflowService.registerHook('SALES_INVOICE', {
      onBeforeTransition: async (tx, hookCtx) => {
        const [salesDoc] = await tx
          .select({
            id: salesDocuments.id,
            branchId: salesDocuments.branchId,
            customData: salesDocuments.customData,
          })
          .from(salesDocuments)
          .where(
            and(
              eq(salesDocuments.id, hookCtx.docId),
              eq(salesDocuments.companyId, hookCtx.companyId),
            ),
          )
          .limit(1);

        if (!salesDoc) {
          return;
        }

        const customData = (salesDoc.customData ?? {}) as Record<
          string,
          unknown
        >;
        const projectRef =
          customData.projectRef !== undefined
            ? customData.projectRef
            : customData.project_ref;

        if (projectRef !== undefined) {
          if (typeof projectRef !== 'string' || projectRef.trim().length === 0) {
            throw new UnprocessableEntityException(
              'SALES_INVOICE customData.projectRef must be a non-empty string when provided',
            );
          }
        }

        const jobOrderId = customData.jobOrderId;
        if (jobOrderId !== undefined && jobOrderId !== null) {
          const parsedJobId = uuidSchema.safeParse(jobOrderId);
          if (!parsedJobId.success) {
            throw new UnprocessableEntityException(
              'SALES_INVOICE customData.jobOrderId must be a valid UUID',
            );
          }

          const [linkedJob] = await tx
            .select({
              id: vSampleJobOrders.id,
              status: vSampleJobOrders.status,
            })
            .from(vSampleJobOrders)
            .where(
              and(
                eq(vSampleJobOrders.id, parsedJobId.data),
                eq(vSampleJobOrders.companyId, hookCtx.companyId),
              ),
            )
            .limit(1);

          if (!linkedJob) {
            throw new NotFoundException(
              `Linked sample job order '${parsedJobId.data}' not found`,
            );
          }
          const isReversalOrRejection =
            hookCtx.toStatus === 'REVERSED' || hookCtx.toStatus === 'DRAFT';
          if (linkedJob.status === 'REVERSED' && !isReversalOrRejection) {
            throw new ConflictException(
              `Linked sample job order '${parsedJobId.data}' has been REVERSED`,
            );
          }
        }
      },
      onAfterPost: async (tx, hookCtx) => {
        await this.logSalesInvoiceHookAudit(tx, hookCtx, 'HOOK_POST');
      },
      onAfterReverse: async (tx, hookCtx) => {
        await this.logSalesInvoiceHookAudit(tx, hookCtx, 'HOOK_REVERSE');
      },
    });
  }

  private async logSalesInvoiceHookAudit(
    tx: ErpTransaction,
    hookCtx: {
      companyId: string;
      branchId: string | null;
      docType: string;
      docId: string;
      fromStatus: DocumentStatus;
      toStatus: DocumentStatus;
      actorUserId: string;
    },
    action: 'HOOK_POST' | 'HOOK_REVERSE',
  ): Promise<void> {
    const [salesDoc] = await tx
      .select({
        id: salesDocuments.id,
        branchId: salesDocuments.branchId,
        customData: salesDocuments.customData,
      })
      .from(salesDocuments)
      .where(
        and(
          eq(salesDocuments.id, hookCtx.docId),
          eq(salesDocuments.companyId, hookCtx.companyId),
        ),
      )
      .limit(1);

    if (!salesDoc) {
      return;
    }

    const customData = (salesDoc.customData ?? {}) as Record<string, unknown>;
    const rawProjectRef =
      customData.projectRef !== undefined
        ? customData.projectRef
        : customData.project_ref;
    const projectRef =
      typeof rawProjectRef === 'string' && rawProjectRef.trim().length > 0
        ? rawProjectRef.trim()
        : null;
    const jobOrderId =
      typeof customData.jobOrderId === 'string' &&
      customData.jobOrderId.trim().length > 0
        ? customData.jobOrderId.trim()
        : null;

    if (!projectRef && !jobOrderId) {
      return;
    }

    await this.auditService.log(tx, {
      companyId: hookCtx.companyId,
      branchId: hookCtx.branchId ?? salesDoc.branchId,
      actorUserId: hookCtx.actorUserId,
      entityType: 'sales_invoice_vertical_hook',
      entityId: hookCtx.docId,
      action,
      afterData: {
        docType: hookCtx.docType,
        fromStatus: hookCtx.fromStatus,
        toStatus: hookCtx.toStatus,
        projectRef,
        jobOrderId,
      },
      correlationId: null,
      ipAddress: null,
    });
  }

  async ensureTables(): Promise<void> {
    if (this.tablesEnsured) {
      return;
    }

    const dbWithExecute = this.db as unknown as {
      execute?: (query: unknown) => Promise<unknown>;
    };
    if (typeof dbWithExecute.execute !== 'function') {
      this.tablesEnsured = true;
      return;
    }

    await dbWithExecute.execute(sql`
      CREATE TABLE IF NOT EXISTS v_sample_job_orders (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        company_id UUID NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
        branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
        doc_number VARCHAR(64) NOT NULL,
        partner_id UUID NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
        warehouse_id UUID REFERENCES warehouses(id) ON DELETE RESTRICT,
        title_en VARCHAR(200) NOT NULL,
        title_ar VARCHAR(200) NOT NULL,
        scheduled_date DATE NOT NULL,
        completion_date DATE,
        status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
        current_workflow_step INTEGER NOT NULL DEFAULT 0,
        labor_fee NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
        parts_cost NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
        total_cost NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
        journal_entry_id UUID REFERENCES journal_entries(id) ON DELETE RESTRICT,
        notes TEXT,
        custom_data JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        posted_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
        posted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        CONSTRAINT chk_v_sample_job_orders_non_negative
          CHECK (labor_fee >= 0 AND parts_cost >= 0 AND total_cost >= 0)
      )
    `);

    await dbWithExecute.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_v_sample_job_orders_company_no
        ON v_sample_job_orders (company_id, doc_number)
    `);

    await dbWithExecute.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_v_sample_job_orders_company_branch
        ON v_sample_job_orders (company_id, branch_id)
    `);

    await dbWithExecute.execute(sql`
      CREATE TABLE IF NOT EXISTS v_sample_job_parts (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        job_order_id UUID NOT NULL REFERENCES v_sample_job_orders(id) ON DELETE CASCADE,
        line_no INTEGER NOT NULL,
        item_id UUID NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
        uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
        qty NUMERIC(19, 6) NOT NULL,
        unit_cost NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
        total_cost NUMERIC(19, 4) NOT NULL DEFAULT 0.0000,
        CONSTRAINT chk_v_sample_job_parts_qty_positive CHECK (qty > 0)
      )
    `);

    await dbWithExecute.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_v_sample_job_parts_line
        ON v_sample_job_parts (job_order_id, line_no)
    `);

    await dbWithExecute.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_v_sample_job_parts_job
        ON v_sample_job_parts (job_order_id)
    `);

    this.tablesEnsured = true;
  }

  private async lockJobOrderForUpdate(
    tx: ErpTransaction,
    companyId: string,
    id: string,
  ): Promise<JobOrderSelect> {
    const res = await tx.execute(
      sql`SELECT id, company_id, branch_id, doc_number, partner_id, warehouse_id,
                 title_en, title_ar, scheduled_date, completion_date, status,
                 current_workflow_step, labor_fee, parts_cost, total_cost,
                 journal_entry_id, notes, custom_data, created_by_user_id,
                 posted_by_user_id, posted_at, created_at, updated_at
          FROM v_sample_job_orders
          WHERE id = ${id} AND company_id = ${companyId}
          FOR UPDATE`,
    );
    const locked = extractRows<LockedJobOrderRow>(res)[0];
    if (!locked) {
      throw new NotFoundException('Sample job order not found');
    }
    return mapLockedJobOrder(locked);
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

  async listJobOrders(ctx: RequestContextData, query: ListJobOrdersQueryDto) {
    await this.ensureTables();

    const conditions: SqlCondition[] = [
      eq(vSampleJobOrders.companyId, ctx.companyId),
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
      conditions.push(inArray(vSampleJobOrders.branchId, allowed));
    }

    if (ctx.effectiveScope === 'OWN') {
      conditions.push(eq(vSampleJobOrders.createdByUserId, ctx.userId));
    }

    if (query.status) {
      conditions.push(eq(vSampleJobOrders.status, query.status));
    }

    if (query.branchId) {
      assertBranchAccess(ctx, query.branchId);
      conditions.push(eq(vSampleJobOrders.branchId, query.branchId));
    }

    if (query.partnerId) {
      conditions.push(eq(vSampleJobOrders.partnerId, query.partnerId));
    }

    if (query.search) {
      const needle = `%${query.search}%`;
      conditions.push(
        sql`(${vSampleJobOrders.docNumber} ILIKE ${needle} OR ${vSampleJobOrders.titleEn} ILIKE ${needle} OR ${vSampleJobOrders.titleAr} ILIKE ${needle})`,
      );
    }

    const offset = (query.page - 1) * query.pageSize;

    const [rows, countRows] = await Promise.all([
      this.db
        .select()
        .from(vSampleJobOrders)
        .where(and(...conditions))
        .orderBy(
          desc(vSampleJobOrders.scheduledDate),
          desc(vSampleJobOrders.createdAt),
        )
        .limit(query.pageSize)
        .offset(offset),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(vSampleJobOrders)
        .where(and(...conditions)),
    ]);

    return {
      items: rows,
      total: Number(countRows[0]?.count ?? 0),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getJobOrderById(ctx: RequestContextData, id: string) {
    await this.ensureTables();

    const [job] = await this.db
      .select()
      .from(vSampleJobOrders)
      .where(
        and(
          eq(vSampleJobOrders.id, id),
          eq(vSampleJobOrders.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!job) {
      throw new NotFoundException('Sample job order not found');
    }

    assertRecordScope(ctx, {
      companyId: job.companyId,
      branchId: job.branchId,
      createdByUserId: job.createdByUserId,
    });

    const parts = await this.db
      .select()
      .from(vSampleJobParts)
      .where(eq(vSampleJobParts.jobOrderId, job.id))
      .orderBy(asc(vSampleJobParts.lineNo));

    return {
      ...job,
      parts,
    };
  }

  async createJobOrder(ctx: RequestContextData, dto: CreateJobOrderBodyDto) {
    await this.ensureTables();

    return withTransaction(this.db, async (tx) => {
      const branchId = await this.resolveBranchId(tx, ctx, dto.branchId);

      const partner = await this.masterDataService.getPartnerOrThrow(
        tx,
        ctx.companyId,
        dto.partnerId,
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
          `Partner '${partner.code}' (${partner.partnerType}) must be CUSTOMER or BOTH`,
        );
      }

      if (dto.parts.length > 0 && !dto.warehouseId) {
        throw new BadRequestException(
          'warehouseId is required when spare parts are included on a job order',
        );
      }

      let resolvedWarehouseId: string | null = null;
      if (dto.warehouseId) {
        const wh = await this.warehousesService.getWarehouseOrThrow(
          tx,
          ctx.companyId,
          dto.warehouseId,
        );
        if (!wh.isActive) {
          throw new UnprocessableEntityException(
            `Warehouse '${wh.code}' is inactive`,
          );
        }
        assertBranchAccess(ctx, wh.branchId);
        resolvedWarehouseId = wh.id;
      }

      const validatedCustomData =
        await this.customFieldsService.validateCustomData(
          tx,
          ctx.companyId,
          'job_order',
          dto.customData ?? {},
          { allowUnknownKeys: true },
        );

      const resolvedParts: Array<{
        lineNo: number;
        itemId: string;
        uomId: string;
        qty: string;
      }> = [];

      for (let i = 0; i < dto.parts.length; i += 1) {
        const part = dto.parts[i]!;
        const item = await this.masterDataService.getItemOrThrow(
          tx,
          ctx.companyId,
          part.itemId,
        );
        if (!item.isActive) {
          throw new UnprocessableEntityException(
            `Item '${item.sku}' is inactive`,
          );
        }
        const effectiveUomId = part.uomId ?? item.baseUomId;
        await this.masterDataService.convertToBaseQty(tx, {
          companyId: ctx.companyId,
          itemId: item.id,
          uomId: effectiveUomId,
          qty: part.qty,
        });

        resolvedParts.push({
          lineNo: i + 1,
          itemId: item.id,
          uomId: effectiveUomId,
          qty: roundQty(part.qty),
        });
      }

      const fiscalYear = Number(dto.scheduledDate.slice(0, 4));
      await this.sequenceService.ensureSequence(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'JOB',
        fiscalYear,
        prefix: 'JOB',
        padding: 5,
      });

      const { formattedNumber } = await this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId,
        docType: 'JOB',
        date: dto.scheduledDate,
      });

      const laborFee = roundMoney(dto.laborFee);

      const [created] = await tx
        .insert(vSampleJobOrders)
        .values({
          companyId: ctx.companyId,
          branchId,
          docNumber: formattedNumber,
          partnerId: partner.id,
          warehouseId: resolvedWarehouseId,
          titleEn: dto.titleEn,
          titleAr: dto.titleAr,
          scheduledDate: dto.scheduledDate,
          completionDate: null,
          status: 'DRAFT',
          currentWorkflowStep: 0,
          laborFee,
          partsCost: '0.0000',
          totalCost: laborFee,
          journalEntryId: null,
          notes: dto.notes ?? null,
          customData: validatedCustomData,
          createdByUserId: ctx.userId,
          postedByUserId: null,
          postedAt: null,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create sample job order');
      }

      let insertedParts: JobPartSelect[] = [];
      if (resolvedParts.length > 0) {
        insertedParts = await tx
          .insert(vSampleJobParts)
          .values(
            resolvedParts.map((p) => ({
              jobOrderId: created.id,
              lineNo: p.lineNo,
              itemId: p.itemId,
              uomId: p.uomId,
              qty: p.qty,
              unitCost: '0.0000',
              totalCost: '0.0000',
            })),
          )
          .returning();
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId,
        actorUserId: ctx.userId,
        entityType: 'sample_job_order',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          docNumber: created.docNumber,
          partnerId: created.partnerId,
          scheduledDate: created.scheduledDate,
          laborFee: created.laborFee,
          partsCount: insertedParts.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...created,
        parts: insertedParts,
      };
    });
  }

  async completeJobOrder(
    ctx: RequestContextData,
    id: string,
    dto: CompleteJobOrderDto,
  ) {
    await this.ensureTables();

    return withTransaction(this.db, async (tx) => {
      const job = await this.lockJobOrderForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: job.companyId,
        branchId: job.branchId,
        createdByUserId: job.createdByUserId,
      });

      if (job.status === 'POSTED' || job.status === 'REVERSED') {
        throw new ConflictException(
          `Job order '${job.docNumber}' is already ${job.status} and cannot be completed`,
        );
      }

      let wfStatus = job.status as DocumentStatus;
      let wfStep = job.currentWorkflowStep;
      if (wfStatus === 'DRAFT') {
        const submitted = await this.workflowService.transition(tx, {
          companyId: ctx.companyId,
          branchId: job.branchId,
          docType: 'JOB_ORDER',
          docId: job.id,
          currentStatus: wfStatus,
          currentStep: wfStep,
          action: 'SUBMIT',
          actorUserId: ctx.userId,
          actorRoleIds: ctx.roleIds,
          allowAdminOverride: ctx.roles.includes('ADMIN'),
          amount: job.laborFee,
        });
        if (submitted.nextStatus !== 'APPROVED') {
          throw new ConflictException(
            `Job order '${job.docNumber}' requires approval workflow completion before posting (status=${submitted.nextStatus})`,
          );
        }
        wfStatus = submitted.nextStatus;
        wfStep = submitted.nextStep;
      }

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: job.branchId,
        docType: 'JOB_ORDER',
        docId: job.id,
        currentStatus: wfStatus,
        currentStep: wfStep,
        action: 'POST',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: job.laborFee,
      });

      const completionDate = dto.completionDate ?? job.scheduledDate;
      await this.orgService.requireOpenFiscalPeriod(
        tx,
        ctx.companyId,
        completionDate,
      );

      const [company] = await tx
        .select({
          id: companies.id,
          baseCurrencyCode: companies.baseCurrencyCode,
        })
        .from(companies)
        .where(eq(companies.id, ctx.companyId))
        .limit(1);

      if (!company) {
        throw new NotFoundException(`Company '${ctx.companyId}' not found`);
      }

      const parts = await tx
        .select()
        .from(vSampleJobParts)
        .where(eq(vSampleJobParts.jobOrderId, job.id))
        .orderBy(asc(vSampleJobParts.lineNo));

      const cogsByAccount = new Map<string, string>();
      const invByAccount = new Map<string, string>();
      let partsCost = '0.0000';
      const updatedParts: JobPartSelect[] = [];

      if (parts.length > 0) {
        if (!job.warehouseId) {
          throw new UnprocessableEntityException(
            `Job order '${job.docNumber}' requires a warehouseId to issue spare parts`,
          );
        }
        const wh = await this.warehousesService.getWarehouseOrThrow(
          tx,
          ctx.companyId,
          job.warehouseId,
        );
        if (!wh.isActive) {
          throw new UnprocessableEntityException(
            `Warehouse '${wh.code}' is inactive`,
          );
        }
        assertBranchAccess(ctx, wh.branchId);

        await this.stockLedgerService.preLockBalances(
          tx,
          ctx.companyId,
          parts.map((p) => ({ warehouseId: wh.id, itemId: p.itemId })),
        );

        for (const part of parts) {
          const entry = await this.stockLedgerService.recordMovement(tx, {
            companyId: ctx.companyId,
            branchId: job.branchId,
            warehouseId: wh.id,
            itemId: part.itemId,
            uomId: part.uomId,
            voucherType: 'JOB',
            voucherId: job.id,
            voucherNumber: job.docNumber,
            postingDate: completionDate,
            qtyDelta: `-${part.qty}`,
            skipServiceItems: true,
            createdByUserId: ctx.userId,
          });

          let partUnitCost = '0.0000';
          let partTotalCost = '0.0000';

          if (entry) {
            partTotalCost = roundMoney(entry.totalCost);
            partUnitCost = roundMoney(
              toDecimal(partTotalCost).div(toDecimal(part.qty)),
            );
            partsCost = addMoney(partsCost, partTotalCost);

            if (toDecimal(partTotalCost).gt(0)) {
              const item = await this.masterDataService.getItemOrThrow(
                tx,
                ctx.companyId,
                part.itemId,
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
                partTotalCost,
              );
              accumulateAccountAmount(
                invByAccount,
                inventoryAccountId,
                partTotalCost,
              );
            }
          }

          const [updatedPart] = await tx
            .update(vSampleJobParts)
            .set({
              unitCost: partUnitCost,
              totalCost: partTotalCost,
            })
            .where(eq(vSampleJobParts.id, part.id))
            .returning();

          updatedParts.push(
            updatedPart ?? {
              ...part,
              unitCost: partUnitCost,
              totalCost: partTotalCost,
            },
          );
        }
      }

      const jeLines: PostJournalLineInput[] = [];
      if (toDecimal(job.laborFee).gt(0)) {
        const partner = await this.masterDataService.getPartnerOrThrow(
          tx,
          ctx.companyId,
          job.partnerId,
        );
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
        const revenueAccountId = await this.resolveCompanyAccountId(
          tx,
          ctx.companyId,
          {
            subTypes: ['SERVICE_REVENUE', 'SALES_REVENUE', 'SALES'],
            fallbackCodes: ['4110'],
            label: 'Service / Sales Revenue',
          },
        );

        jeLines.push({
          accountId: arAccountId,
          partnerId: job.partnerId,
          description: `Job Order Labor AR ${job.docNumber}`,
          currencyCode: company.baseCurrencyCode,
          exchangeRate: '1.000000',
          debit: job.laborFee,
          credit: '0.0000',
        });
        jeLines.push({
          accountId: revenueAccountId,
          description: `Job Order Service Revenue ${job.docNumber}`,
          currencyCode: company.baseCurrencyCode,
          exchangeRate: '1.000000',
          debit: '0.0000',
          credit: job.laborFee,
        });
      }

      for (const [accountId, amount] of cogsByAccount.entries()) {
        jeLines.push({
          accountId,
          description: `Job Order Parts COGS ${job.docNumber}`,
          currencyCode: company.baseCurrencyCode,
          exchangeRate: '1.000000',
          debit: amount,
          credit: '0.0000',
        });
      }
      for (const [accountId, amount] of invByAccount.entries()) {
        jeLines.push({
          accountId,
          description: `Job Order Parts Inventory Issue ${job.docNumber}`,
          currencyCode: company.baseCurrencyCode,
          exchangeRate: '1.000000',
          debit: '0.0000',
          credit: amount,
        });
      }

      let journalEntryId: string | null = job.journalEntryId;
      if (jeLines.length >= 2) {
        const je = await this.postingEngineService.postEntry(tx, {
          companyId: ctx.companyId,
          branchId: job.branchId,
          postingDate: completionDate,
          sourceModule: 'verticals',
          sourceDocType: 'JOB_ORDER',
          sourceDocId: job.id,
          sourceDocNumber: job.docNumber,
          memo: `Job Order ${job.docNumber}: ${job.titleEn}`,
          postedByUserId: ctx.userId,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
          lines: jeLines,
        });
        journalEntryId = je.id;
      }

      const totalCost = addMoney(partsCost, job.laborFee);
      const postedAt = new Date();

      const [completed] = await tx
        .update(vSampleJobOrders)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          completionDate,
          partsCost,
          totalCost,
          journalEntryId,
          postedByUserId: ctx.userId,
          postedAt,
          updatedAt: postedAt,
        })
        .where(eq(vSampleJobOrders.id, job.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: job.branchId,
        actorUserId: ctx.userId,
        entityType: 'sample_job_order',
        entityId: job.id,
        action: 'COMPLETE',
        beforeData: { status: job.status },
        afterData: {
          status: wf.nextStatus,
          completionDate,
          partsCost,
          totalCost,
          journalEntryId,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...(completed ?? {
          ...job,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          completionDate,
          partsCost,
          totalCost,
          journalEntryId,
          postedByUserId: ctx.userId,
          postedAt,
        }),
        parts: updatedParts,
      };
    });
  }

  async reverseJobOrder(
    ctx: RequestContextData,
    id: string,
    dto: ReverseJobOrderDto,
  ) {
    await this.ensureTables();

    return withTransaction(this.db, async (tx) => {
      const job = await this.lockJobOrderForUpdate(tx, ctx.companyId, id);

      assertRecordScope(ctx, {
        companyId: job.companyId,
        branchId: job.branchId,
        createdByUserId: job.createdByUserId,
      });

      if (job.status === 'REVERSED') {
        throw new ConflictException(
          `Job order '${job.docNumber}' has already been reversed`,
        );
      }

      if (job.status !== 'POSTED') {
        throw new ConflictException(
          `Only POSTED job orders can be reversed (current status: ${job.status})`,
        );
      }

      const wf = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: job.branchId,
        docType: 'JOB_ORDER',
        docId: job.id,
        currentStatus: 'POSTED',
        currentStep: job.currentWorkflowStep,
        action: 'REVERSE',
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride: ctx.roles.includes('ADMIN'),
        amount: job.totalCost,
        comment: dto.reason,
      });

      const reversalDate =
        dto.postingDate ?? job.completionDate ?? job.scheduledDate;

      await this.orgService.requireOpenFiscalPeriod(
        tx,
        ctx.companyId,
        reversalDate,
      );

      // Lock order (docs/architecture/03 section 6): job -> fiscal period -> stock balances ->
      // STKR counter (inside reverseVoucher) -> journal counter LAST, same as the posting flow.
      const [existingStock] = await tx
        .select({ id: stockLedgerEntries.id })
        .from(stockLedgerEntries)
        .where(
          and(
            eq(stockLedgerEntries.companyId, ctx.companyId),
            eq(stockLedgerEntries.voucherType, 'JOB'),
            eq(stockLedgerEntries.voucherId, job.id),
            eq(stockLedgerEntries.isReversal, false),
          ),
        )
        .limit(1);

      let journalAdjustmentLines: StockValueJournalLine[] = [];
      if (existingStock) {
        // The reversal voucher number comes from the dedicated STKR series, provisioned by
        // reverseVoucher itself (it no longer consumes the JOB series).
        const stockReversal = await this.stockLedgerService.reverseVoucher(tx, {
          companyId: ctx.companyId,
          voucherType: 'JOB',
          voucherId: job.id,
          actorUserId: ctx.userId,
          postingDate: reversalDate,
          reason: dto.reason,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
        });
        journalAdjustmentLines = stockReversal?.journalAdjustmentLines ?? [];
      }

      let contraJournalEntryId: string | null = null;
      if (job.journalEntryId) {
        const contra = await this.postingEngineService.reverseEntry(tx, {
          companyId: ctx.companyId,
          entryId: job.journalEntryId,
          actorUserId: ctx.userId,
          postingDate: reversalDate,
          reason: dto.reason,
          correlationId: ctx.correlationId,
          ipAddress: ctx.ipAddress ?? null,
          ...(journalAdjustmentLines.length > 0
            ? { extraLines: journalAdjustmentLines }
            : {}),
        });
        contraJournalEntryId = contra.id;
      }

      const [reversed] = await tx
        .update(vSampleJobOrders)
        .set({
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
          updatedAt: new Date(),
        })
        .where(eq(vSampleJobOrders.id, job.id))
        .returning();

      const parts = await tx
        .select()
        .from(vSampleJobParts)
        .where(eq(vSampleJobParts.jobOrderId, job.id))
        .orderBy(asc(vSampleJobParts.lineNo));

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: job.branchId,
        actorUserId: ctx.userId,
        entityType: 'sample_job_order',
        entityId: job.id,
        action: 'REVERSE',
        beforeData: {
          status: job.status,
          journalEntryId: job.journalEntryId,
        },
        afterData: {
          status: wf.nextStatus,
          contraJournalEntryId,
          reason: dto.reason ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...(reversed ?? {
          ...job,
          status: wf.nextStatus,
          currentWorkflowStep: wf.nextStep,
        }),
        parts,
      };
    });
  }
}
