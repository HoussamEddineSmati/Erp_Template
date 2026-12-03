import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  ALL_CORE_PERMISSIONS,
  CORE_PERMISSIONS,
  DOCUMENT_ACTIONS,
  DOCUMENT_STATUSES,
  type DocumentAction,
  type DocumentStatus,
  hasPermission,
  nonNegativeMoneySchema,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import {
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { AuditService } from '../audit/audit.service';
import { WorkflowService } from './workflow.service';
import type { CreateWorkflowInput } from './workflow.types';

const workflowStepCompatSchema = z.object({
  stepOrder: z.number().int().min(1),
  roleId: uuidSchema,
  minAmount: nonNegativeMoneySchema.optional(),
  actionLabelEn: z.string().trim().min(1).max(160).optional(),
  actionLabelAr: z.string().trim().min(1).max(160).optional(),
  requireComment: z.boolean().default(false),
});

const createWorkflowCompatSchema = z
  .object({
    companyId: uuidSchema.optional(),
    docType: z.string().trim().min(2).max(64),
    name: z.string().trim().min(1).max(200).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    minAmount: nonNegativeMoneySchema.optional(),
    isActive: z.boolean().default(true),
    steps: z.array(workflowStepCompatSchema).min(1),
  })
  .superRefine((data, ctx) => {
    if (!data.nameEn && !data.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'nameEn or name is required',
        path: ['nameEn'],
      });
    }
  })
  .transform((data): CreateWorkflowInput => {
    const nameEn = data.nameEn ?? data.name ?? data.docType;
    const nameAr = data.nameAr ?? data.name ?? nameEn;
    const stepMin = data.steps.find((s) => s.minAmount !== undefined)?.minAmount;
    const minAmount = data.minAmount ?? stepMin ?? '0.0000';
    return {
      companyId: data.companyId,
      docType: data.docType,
      nameEn,
      nameAr,
      minAmount,
      isActive: data.isActive,
      steps: data.steps.map((s) => ({
        stepOrder: s.stepOrder,
        roleId: s.roleId,
        actionLabelEn: s.actionLabelEn ?? `Step ${s.stepOrder} Approval`,
        actionLabelAr: s.actionLabelAr ?? `اعتماد الخطوة ${s.stepOrder}`,
        requireComment: s.requireComment,
      })),
    };
  });

const transitionRequestSchema = z.object({
  docType: z.string().trim().min(2).max(64),
  docId: uuidSchema,
  currentStatus: z.enum(DOCUMENT_STATUSES),
  currentStep: z.number().int().min(0).optional(),
  action: z.enum(DOCUMENT_ACTIONS),
  amount: nonNegativeMoneySchema.optional(),
  comment: z.string().trim().max(500).optional(),
});

const listWorkflowsQuerySchema = z.object({
  docType: z.string().trim().min(1).max(64).optional(),
});

@ApiTags('workflows')
@ApiBearerAuth()
@Controller('workflows')
export class WorkflowController {
  constructor(
    private readonly workflowService: WorkflowService,
    private readonly auditService: AuditService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.workflow.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listWorkflowsQuerySchema))
    query: { docType?: string },
  ) {
    const data = await this.workflowService.listDefinitions(ctx, query.docType);
    return { data };
  }

  @Post()
  @RequirePermissions(CORE_PERMISSIONS.workflow.manage)
  async create(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createWorkflowCompatSchema))
    body: CreateWorkflowInput,
  ) {
    const data = await this.workflowService.createDefinition(ctx, body);
    return { data };
  }

  @Post('transition')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.workflow.manage)
  async transition(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(transitionRequestSchema))
    body: {
      docType: string;
      docId: string;
      currentStatus: DocumentStatus;
      currentStep?: number;
      action: DocumentAction;
      amount?: string;
      comment?: string;
    },
  ) {
    if (!hasPermission(ctx.permissions, CORE_PERMISSIONS.workflow.manage)) {
      throw new ForbiddenException(
        'Actor lacks permission workflow:definition:manage',
      );
    }

    const allowAdminOverride =
      ctx.permissions.includes('*:*:*') ||
      ALL_CORE_PERMISSIONS.every((perm) => hasPermission(ctx.permissions, perm));

    const data = await withTransaction(this.db, async (tx) => {
      const result = await this.workflowService.transition(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        docType: body.docType,
        docId: body.docId,
        currentStatus: body.currentStatus,
        currentStep: body.currentStep,
        action: body.action,
        actorUserId: ctx.userId,
        actorRoleIds: ctx.roleIds,
        allowAdminOverride,
        amount: body.amount,
        comment: body.comment,
      });

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: body.docType,
        entityId: body.docId,
        action: `WORKFLOW_${body.action}`,
        beforeData: {
          status: result.previousStatus,
          step: result.previousStep,
        },
        afterData: {
          status: result.nextStatus,
          step: result.nextStep,
          comment: body.comment ?? null,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return result;
    });

    return { data };
  }
}
