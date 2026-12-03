import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  and,
  asc,
  eq,
  inArray,
  roles,
  workflowDefinitions,
  workflowSteps,
} from '@erp/database';
import {
  type DocumentStatus,
  InvalidDocumentTransitionError,
  resolveActionTargetStatus,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  DRIZZLE_DB,
  type ErpDatabase,
  type ErpTransaction,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { AuditService } from '../audit/audit.service';
import type {
  CreateWorkflowInput,
  WorkflowHook,
  WorkflowHookContext,
  WorkflowTransitionInput,
  WorkflowTransitionResult,
} from './workflow.types';

@Injectable()
export class WorkflowService {
  private readonly hooks = new Map<string, WorkflowHook[]>();

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  registerHook(docType: string, hook: WorkflowHook): void {
    const existing = this.hooks.get(docType) ?? [];
    existing.push(hook);
    this.hooks.set(docType, existing);
  }

  async transition(
    tx: ErpTransaction,
    input: WorkflowTransitionInput,
  ): Promise<WorkflowTransitionResult> {
    const activeDefs = await tx
      .select()
      .from(workflowDefinitions)
      .where(
        and(
          eq(workflowDefinitions.companyId, input.companyId),
          eq(workflowDefinitions.docType, input.docType),
          eq(workflowDefinitions.isActive, true),
        ),
      );

    const stepsByDef = new Map<string, Array<typeof workflowSteps.$inferSelect>>();
    if (activeDefs.length > 0) {
      const allSteps = await tx
        .select()
        .from(workflowSteps)
        .where(
          inArray(
            workflowSteps.workflowDefinitionId,
            activeDefs.map((d) => d.id),
          ),
        )
        .orderBy(asc(workflowSteps.stepOrder));
      for (const step of allSteps) {
        const list = stepsByDef.get(step.workflowDefinitionId) ?? [];
        list.push(step);
        stepsByDef.set(step.workflowDefinitionId, list);
      }
    }

    const amountDec = toDecimal(input.amount ?? '0');
    const matchingDefs = activeDefs
      .filter((def) => amountDec.gte(toDecimal(def.minAmount)))
      .sort((a, b) => toDecimal(b.minAmount).comparedTo(toDecimal(a.minAmount)));

    const matchingDef =
      matchingDefs.find((d) => (stepsByDef.get(d.id)?.length ?? 0) > 0) ?? null;
    const steps = matchingDef ? (stepsByDef.get(matchingDef.id) ?? []) : [];

    const requiresApproval = Boolean(matchingDef && steps.length > 0);
    const currentStep = input.currentStep ?? 0;

    let effectiveWorkflowDefId: string | null = matchingDef?.id ?? null;
    let nextStatus: DocumentStatus;
    let nextStep = 0;

    try {
      switch (input.action) {
        case 'SUBMIT': {
          nextStatus = resolveActionTargetStatus(
            input.currentStatus,
            'SUBMIT',
            { requiresApproval },
          );
          nextStep = requiresApproval ? steps[0]!.stepOrder : 0;
          break;
        }
        case 'APPROVE': {
          if (input.currentStatus === 'DRAFT') {
            if (requiresApproval) {
              throw new ConflictException(
                'Document requires approval workflow submission before approval',
              );
            }
            nextStatus = resolveActionTargetStatus(
              input.currentStatus,
              'APPROVE',
              { requiresApproval: false },
            );
            nextStep = 0;
            break;
          }

          if (input.currentStatus !== 'PENDING_APPROVAL') {
            resolveActionTargetStatus(input.currentStatus, 'APPROVE', {
              requiresApproval,
            });
            throw new ConflictException('Invalid workflow transition');
          }

          const resolved = this.resolvePendingStepForDecision({
            activeDefs,
            matchingDef,
            stepsByDef,
            currentStep,
            input,
            verb: 'approving',
          });
          if (!resolved) {
            nextStatus = 'APPROVED';
            nextStep = 0;
            break;
          }

          effectiveWorkflowDefId = resolved.effectiveWorkflowDefId;
          const subsequentStep = resolved.approvalSteps[resolved.stepIndex + 1];
          if (subsequentStep) {
            nextStatus = 'PENDING_APPROVAL';
            nextStep = subsequentStep.stepOrder;
          } else {
            nextStatus = 'APPROVED';
            nextStep = 0;
          }
          break;
        }
        case 'REJECT': {
          nextStatus = resolveActionTargetStatus(input.currentStatus, 'REJECT');
          const resolved = this.resolvePendingStepForDecision({
            activeDefs,
            matchingDef,
            stepsByDef,
            currentStep,
            input,
            verb: 'rejecting',
          });
          if (resolved) {
            effectiveWorkflowDefId = resolved.effectiveWorkflowDefId;
          }
          nextStep = 0;
          break;
        }
        case 'POST': {
          nextStatus = resolveActionTargetStatus(input.currentStatus, 'POST');
          nextStep = 0;
          break;
        }
        case 'REVERSE': {
          nextStatus = resolveActionTargetStatus(
            input.currentStatus,
            'REVERSE',
          );
          nextStep = 0;
          break;
        }
      }
    } catch (err) {
      if (err instanceof InvalidDocumentTransitionError) {
        throw new ConflictException(err.message);
      }
      throw err;
    }

    const hookCtx: WorkflowHookContext = {
      companyId: input.companyId,
      branchId: input.branchId ?? null,
      docType: input.docType,
      docId: input.docId,
      fromStatus: input.currentStatus,
      toStatus: nextStatus,
      actorUserId: input.actorUserId,
      comment: input.comment,
    };

    const docHooks = this.hooks.get(input.docType) ?? [];
    for (const hook of docHooks) {
      if (hook.onBeforeTransition) {
        await hook.onBeforeTransition(tx, hookCtx);
      }
    }

    if (nextStatus === 'POSTED') {
      for (const hook of docHooks) {
        if (hook.onAfterPost) {
          await hook.onAfterPost(tx, hookCtx);
        }
      }
    } else if (nextStatus === 'REVERSED') {
      for (const hook of docHooks) {
        if (hook.onAfterReverse) {
          await hook.onAfterReverse(tx, hookCtx);
        }
      }
    }

    return {
      docId: input.docId,
      docType: input.docType,
      previousStatus: input.currentStatus,
      nextStatus,
      status: nextStatus,
      previousStep: currentStep,
      nextStep,
      workflowDefinitionId: effectiveWorkflowDefId,
    };
  }

  private resolvePendingStepForDecision(params: {
    activeDefs: Array<typeof workflowDefinitions.$inferSelect>;
    matchingDef: typeof workflowDefinitions.$inferSelect | null;
    stepsByDef: Map<string, Array<typeof workflowSteps.$inferSelect>>;
    currentStep: number;
    input: WorkflowTransitionInput;
    verb: 'approving' | 'rejecting';
  }): {
    effectiveWorkflowDefId: string | null;
    approvalSteps: Array<typeof workflowSteps.$inferSelect>;
    stepIndex: number;
  } | null {
    const { activeDefs, matchingDef, stepsByDef, currentStep, input, verb } =
      params;
    if (activeDefs.length === 0) {
      return null;
    }
    if (input.amount === undefined) {
      throw new BadRequestException(
        `Document amount is required when ${verb} a pending workflow`,
      );
    }

    let targetDef = matchingDef;
    let approvalSteps = targetDef ? (stepsByDef.get(targetDef.id) ?? []) : [];

    if (approvalSteps.length === 0) {
      const sortedAsc = [...activeDefs].sort((a, b) =>
        toDecimal(a.minAmount).comparedTo(toDecimal(b.minAmount)),
      );
      targetDef =
        sortedAsc.find((d) => (stepsByDef.get(d.id)?.length ?? 0) > 0) ?? null;
      if (!targetDef) {
        throw new ConflictException(
          'Workflow definition has no approval steps configured',
        );
      }
      approvalSteps = stepsByDef.get(targetDef.id) ?? [];
    }

    const stepIndex =
      currentStep === 0
        ? 0
        : approvalSteps.findIndex((s) => s.stepOrder === currentStep);
    const activeStep = stepIndex >= 0 ? approvalSteps[stepIndex] : undefined;
    if (!activeStep) {
      throw new ConflictException(
        `Workflow step ${currentStep} is not defined for this rule`,
      );
    }

    if (
      !input.allowAdminOverride &&
      !input.actorRoleIds.includes(activeStep.roleId)
    ) {
      throw new ForbiddenException(
        verb === 'approving'
          ? 'Actor does not hold the required approval role for this step'
          : 'Actor does not hold the required role to reject this step',
      );
    }

    if (activeStep.requireComment && !input.comment?.trim()) {
      throw new BadRequestException(
        verb === 'approving'
          ? 'A comment is required to approve this workflow step'
          : 'A comment is required when rejecting this workflow step',
      );
    }

    return {
      effectiveWorkflowDefId: targetDef!.id,
      approvalSteps,
      stepIndex,
    };
  }

  async listDefinitions(ctx: RequestContextData, docType?: string) {
    const defs = docType
      ? await this.db
          .select()
          .from(workflowDefinitions)
          .where(
            and(
              eq(workflowDefinitions.companyId, ctx.companyId),
              eq(workflowDefinitions.docType, docType),
            ),
          )
      : await this.db
          .select()
          .from(workflowDefinitions)
          .where(eq(workflowDefinitions.companyId, ctx.companyId));

    if (defs.length === 0) {
      return [];
    }

    const defIds = defs.map((d) => d.id);
    const stepRows = await this.db
      .select()
      .from(workflowSteps)
      .where(inArray(workflowSteps.workflowDefinitionId, defIds))
      .orderBy(asc(workflowSteps.stepOrder));

    const stepsByDef = new Map<string, Array<typeof workflowSteps.$inferSelect>>();
    for (const step of stepRows) {
      const list = stepsByDef.get(step.workflowDefinitionId) ?? [];
      list.push(step);
      stepsByDef.set(step.workflowDefinitionId, list);
    }

    return defs.map((def) => ({
      ...def,
      steps: stepsByDef.get(def.id) ?? [],
    }));
  }

  async createDefinition(ctx: RequestContextData, input: CreateWorkflowInput) {
    if (input.companyId && input.companyId !== ctx.companyId) {
      throw new ForbiddenException(
        'Cannot create workflow definition for another company',
      );
    }

    const roleIds = Array.from(new Set(input.steps.map((s) => s.roleId)));
    const validRoles = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(eq(roles.companyId, ctx.companyId), inArray(roles.id, roleIds)),
      );
    if (validRoles.length !== roleIds.length) {
      throw new BadRequestException(
        'One or more workflow step roleIds do not exist in active company',
      );
    }

    const stepOrders = input.steps.map((s) => s.stepOrder);
    if (new Set(stepOrders).size !== stepOrders.length) {
      throw new BadRequestException('Duplicate stepOrder in workflow steps');
    }

    return withTransaction(this.db, async (tx) => {
      const [def] = await tx
        .insert(workflowDefinitions)
        .values({
          companyId: ctx.companyId,
          docType: input.docType,
          nameEn: input.nameEn,
          nameAr: input.nameAr,
          minAmount: input.minAmount,
          isActive: input.isActive,
        })
        .returning();

      if (!def) {
        throw new Error('Failed to create workflow definition');
      }

      const insertedSteps = await tx
        .insert(workflowSteps)
        .values(
          input.steps.map((s) => ({
            workflowDefinitionId: def.id,
            stepOrder: s.stepOrder,
            roleId: s.roleId,
            actionLabelEn: s.actionLabelEn,
            actionLabelAr: s.actionLabelAr,
            requireComment: s.requireComment,
          })),
        )
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'workflow_definition',
        entityId: def.id,
        action: 'CREATE',
        afterData: {
          docType: def.docType,
          minAmount: def.minAmount,
          stepCount: insertedSteps.length,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return {
        ...def,
        steps: insertedSteps,
      };
    });
  }
}
