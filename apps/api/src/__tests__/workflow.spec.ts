import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { ALL_CORE_PERMISSIONS, CORE_PERMISSIONS } from '@erp/shared';
import { describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import type { AuditService } from '../modules/core/audit/audit.service';
import { WorkflowController } from '../modules/core/workflow/workflow.controller';
import { WorkflowService } from '../modules/core/workflow/workflow.service';

interface MockWorkflowDef {
  id: string;
  companyId: string;
  docType: string;
  minAmount: string;
  isActive: boolean;
}

interface MockWorkflowStep {
  id: string;
  workflowDefinitionId: string;
  stepOrder: number;
  roleId: string;
  requireComment: boolean;
}

function createWorkflowHarness(
  defs: MockWorkflowDef[],
  steps: MockWorkflowStep[],
) {
  let selectCall = 0;

  const mockTx = {
    select: vi.fn(() => {
      const idx = selectCall++;
      if (idx === 0) {
        return {
          from: vi.fn(() => ({
            where: vi.fn(async () => defs.filter((d) => d.isActive)),
          })),
        };
      }
      return {
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(async () =>
              [...steps].sort((a, b) => a.stepOrder - b.stepOrder),
            ),
          })),
        })),
      };
    }),
  } as unknown as ErpTransaction;

  const service = new WorkflowService(
    {} as ErpDatabase,
    { log: vi.fn() } as unknown as AuditService,
  );

  return {
    service,
    resetSelect: () => {
      selectCall = 0;
    },
    mockTx,
  };
}

describe('WorkflowService (F11)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchId = '22222222-2222-4222-8222-222222222222';
  const docId = '33333333-3333-4333-8333-333333333333';
  const actorUserId = '44444444-4444-4444-8444-444444444444';
  const managerRoleId = '55555555-5555-4555-8555-555555555555';
  const directorRoleId = '66666666-6666-4666-8666-666666666666';
  const clerkRoleId = '77777777-7777-4777-8777-777777777777';

  it('bypasses approval (DRAFT -> APPROVED) when amount is strictly below minAmount', async () => {
    const { service, mockTx } = createWorkflowHarness(
      [
        {
          id: 'wf-1',
          companyId,
          docType: 'SALES_INVOICE',
          minAmount: '10000.0000',
          isActive: true,
        },
      ],
      [
        {
          id: 'st-1',
          workflowDefinitionId: 'wf-1',
          stepOrder: 1,
          roleId: managerRoleId,
          requireComment: false,
        },
      ],
    );

    const res = await service.transition(mockTx, {
      companyId,
      branchId,
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'DRAFT',
      action: 'SUBMIT',
      actorUserId,
      actorRoleIds: [clerkRoleId],
      amount: '9999.9999',
    });

    expect(res.nextStatus).toBe('APPROVED');
    expect(res.nextStep).toBe(0);
    expect(res.workflowDefinitionId).toBeNull();
  });

  it('routes DRAFT -> PENDING_APPROVAL when amount >= minAmount', async () => {
    const { service, mockTx } = createWorkflowHarness(
      [
        {
          id: 'wf-1',
          companyId,
          docType: 'SALES_INVOICE',
          minAmount: '10000.0000',
          isActive: true,
        },
      ],
      [
        {
          id: 'st-1',
          workflowDefinitionId: 'wf-1',
          stepOrder: 1,
          roleId: managerRoleId,
          requireComment: false,
        },
      ],
    );

    const res = await service.transition(mockTx, {
      companyId,
      branchId,
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'DRAFT',
      action: 'SUBMIT',
      actorUserId,
      actorRoleIds: [clerkRoleId],
      amount: '10000.0000',
    });

    expect(res.nextStatus).toBe('PENDING_APPROVAL');
    expect(res.nextStep).toBe(1);
    expect(res.workflowDefinitionId).toBe('wf-1');
  });

  it('enforces sequential multi-step approvals and role authorization', async () => {
    const defs = [
      {
        id: 'wf-multi',
        companyId,
        docType: 'PURCHASE_ORDER',
        minAmount: '5000.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-1',
        workflowDefinitionId: 'wf-multi',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: false,
      },
      {
        id: 'st-2',
        workflowDefinitionId: 'wf-multi',
        stepOrder: 2,
        roleId: directorRoleId,
        requireComment: true,
      },
    ];

    const h1 = createWorkflowHarness(defs, steps);
    const step1Result = await h1.service.transition(h1.mockTx, {
      companyId,
      branchId,
      docType: 'PURCHASE_ORDER',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      currentStep: 1,
      action: 'APPROVE',
      actorUserId,
      actorRoleIds: [managerRoleId],
      amount: '12000.0000',
    });
    expect(step1Result.nextStatus).toBe('PENDING_APPROVAL');
    expect(step1Result.nextStep).toBe(2);

    const hWrongRole = createWorkflowHarness(defs, steps);
    await expect(
      hWrongRole.service.transition(hWrongRole.mockTx, {
        companyId,
        branchId,
        docType: 'PURCHASE_ORDER',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        currentStep: 2,
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [managerRoleId],
        amount: '12000.0000',
        comment: 'Manager trying step 2',
      }),
    ).rejects.toThrow(ForbiddenException);

    const hNoComment = createWorkflowHarness(defs, steps);
    await expect(
      hNoComment.service.transition(hNoComment.mockTx, {
        companyId,
        branchId,
        docType: 'PURCHASE_ORDER',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        currentStep: 2,
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [directorRoleId],
        amount: '12000.0000',
        comment: '   ',
      }),
    ).rejects.toThrow(BadRequestException);

    const h2 = createWorkflowHarness(defs, steps);
    const step2Result = await h2.service.transition(h2.mockTx, {
      companyId,
      branchId,
      docType: 'PURCHASE_ORDER',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      currentStep: 2,
      action: 'APPROVE',
      actorUserId,
      actorRoleIds: [directorRoleId],
      amount: '12000.0000',
      comment: 'Approved by Finance Director',
    });
    expect(step2Result.nextStatus).toBe('APPROVED');
    expect(step2Result.nextStep).toBe(0);
  });

  it('rejects illegal lifecycle transitions with ConflictException (409)', async () => {
    const defs = [
      {
        id: 'wf-1',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '0.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-1',
        workflowDefinitionId: 'wf-1',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: false,
      },
    ];

    const hDraftPost = createWorkflowHarness(defs, steps);
    await expect(
      hDraftPost.service.transition(hDraftPost.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'DRAFT',
        action: 'POST',
        actorUserId,
        actorRoleIds: [managerRoleId],
      }),
    ).rejects.toThrow(ConflictException);

    const hDraftApprove = createWorkflowHarness(defs, steps);
    await expect(
      hDraftApprove.service.transition(hDraftApprove.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'DRAFT',
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [managerRoleId],
        amount: '500.0000',
      }),
    ).rejects.toThrow(ConflictException);

    const hReversed = createWorkflowHarness(defs, steps);
    await expect(
      hReversed.service.transition(hReversed.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'REVERSED',
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [managerRoleId],
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('executes registered hooks (onBeforeTransition, onAfterPost, onAfterReverse)', async () => {
    const events: string[] = [];

    const hPost = createWorkflowHarness([], []);
    hPost.service.registerHook('SALES_INVOICE', {
      onBeforeTransition: (_tx, ctx) => {
        events.push(`before:${ctx.fromStatus}->${ctx.toStatus}`);
      },
      onAfterPost: (_tx, ctx) => {
        events.push(`afterPost:${ctx.docId}`);
      },
      onAfterReverse: (_tx, ctx) => {
        events.push(`afterReverse:${ctx.docId}`);
      },
    });

    await hPost.service.transition(hPost.mockTx, {
      companyId,
      branchId,
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'APPROVED',
      action: 'POST',
      actorUserId,
      actorRoleIds: [managerRoleId],
    });

    hPost.resetSelect();
    await hPost.service.transition(hPost.mockTx, {
      companyId,
      branchId,
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'POSTED',
      action: 'REVERSE',
      actorUserId,
      actorRoleIds: [managerRoleId],
    });

    expect(events).toEqual([
      'before:APPROVED->POSTED',
      `afterPost:${docId}`,
      'before:POSTED->REVERSED',
      `afterReverse:${docId}`,
    ]);
  });

  it('requires workflow:definition:manage on WorkflowController.transition and prevents amount-omission/low-amount approval bypass', async () => {
    const requiredPerms = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      WorkflowController.prototype.transition,
    );
    expect(requiredPerms).toEqual([CORE_PERMISSIONS.workflow.manage]);

    const defs = [
      {
        id: 'wf-inv',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '10000.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-inv-1',
        workflowDefinitionId: 'wf-inv',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: false,
      },
    ];

    const hOmitted = createWorkflowHarness(defs, steps);
    await expect(
      hOmitted.service.transition(hOmitted.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [clerkRoleId],
      }),
    ).rejects.toThrow(BadRequestException);

    const hZeroAmountNonApprover = createWorkflowHarness(defs, steps);
    await expect(
      hZeroAmountNonApprover.service.transition(hZeroAmountNonApprover.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [clerkRoleId],
        amount: '0.0000',
      }),
    ).rejects.toThrow(ForbiddenException);

    const controller = new WorkflowController(
      hZeroAmountNonApprover.service,
      { log: vi.fn() } as unknown as AuditService,
      {} as ErpDatabase,
    );
    const unprivCtx: RequestContextData = {
      userId: actorUserId,
      email: 'clerk@erp.local',
      companyId,
      activeBranchId: branchId,
      branchId,
      allowedBranchIds: [branchId],
      roleIds: [clerkRoleId],
      roles: ['BRANCH_CLERK'],
      permissions: ['sales:invoice:read'],
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      locale: 'en',
      correlationId: 'corr-wf',
    };
    await expect(
      controller.transition(unprivCtx, {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'APPROVED',
        action: 'POST',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows *:*:* ADMIN override via WorkflowController.transition while enforcing 403 for non-*:*:* workflow managers and 400 on omitted amount/comment', async () => {
    const adminRoleId = '88888888-8888-4888-8888-888888888888';
    const defs = [
      {
        id: 'wf-inv',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '10000.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-inv-1',
        workflowDefinitionId: 'wf-inv',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: true,
      },
    ];

    const h = createWorkflowHarness(defs, steps);
    const mockDb = {
      transaction: vi.fn(async (fn: (tx: ErpTransaction) => Promise<unknown>) => {
        h.resetSelect();
        return fn(h.mockTx);
      }),
    } as unknown as ErpDatabase;

    const controller = new WorkflowController(
      h.service,
      { log: vi.fn() } as unknown as AuditService,
      mockDb,
    );

    const adminCtx: RequestContextData = {
      userId: actorUserId,
      email: 'admin@erp.local',
      companyId,
      activeBranchId: branchId,
      branchId,
      allowedBranchIds: null,
      roleIds: [adminRoleId],
      roles: ['ADMIN'],
      permissions: ['*:*:*'],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
      locale: 'en',
      correlationId: 'corr-wf-admin',
    };

    const approveRes = await controller.transition(adminCtx, {
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      action: 'APPROVE',
      amount: '5000.0000',
      comment: 'Admin override approval',
    });
    expect(approveRes.data.nextStatus).toBe('APPROVED');

    const rejectRes = await controller.transition(adminCtx, {
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      action: 'REJECT',
      amount: '5000.0000',
      comment: 'Admin override rejection',
    });
    expect(rejectRes.data.nextStatus).toBe('DRAFT');

    // Option A: even *:*:* caller must supply amount on PENDING_APPROVAL REJECT
    await expect(
      controller.transition(adminCtx, {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        comment: 'Missing amount',
      }),
    ).rejects.toThrow(BadRequestException);

    // Non-*:*:* user with workflow:definition:manage cannot bypass step role
    const nonAdminWfMgrCtx: RequestContextData = {
      ...adminCtx,
      email: 'wfmgr@erp.local',
      roleIds: [clerkRoleId],
      roles: ['WF_MANAGER'],
      permissions: [CORE_PERMISSIONS.workflow.manage],
    };

    await expect(
      controller.transition(nonAdminWfMgrCtx, {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        amount: '15000.0000',
        comment: 'Not finance manager',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.transition(nonAdminWfMgrCtx, {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        amount: '15000.0000',
        comment: 'Not finance manager',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows seeded ADMIN override with expanded ALL_CORE_PERMISSIONS (without *:*:*) while rejecting workflow:definition:manage + non-approver role with 403', async () => {
    const adminRoleId = '88888888-8888-4888-8888-888888888888';
    const defs = [
      {
        id: 'wf-inv',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '10000.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-inv-1',
        workflowDefinitionId: 'wf-inv',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: false,
      },
    ];

    const h = createWorkflowHarness(defs, steps);
    const mockDb = {
      transaction: vi.fn(async (fn: (tx: ErpTransaction) => Promise<unknown>) => {
        h.resetSelect();
        return fn(h.mockTx);
      }),
    } as unknown as ErpDatabase;

    const controller = new WorkflowController(
      h.service,
      { log: vi.fn() } as unknown as AuditService,
      mockDb,
    );

    const seededAdminCtx: RequestContextData = {
      userId: actorUserId,
      email: 'admin@erp.local',
      companyId,
      activeBranchId: branchId,
      branchId,
      allowedBranchIds: null,
      roleIds: [adminRoleId],
      roles: ['ADMIN'],
      permissions: [...ALL_CORE_PERMISSIONS],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
      locale: 'en',
      correlationId: 'corr-wf-seeded-admin',
    };
    expect(seededAdminCtx.permissions.includes('*:*:*')).toBe(false);

    const approveRes = await controller.transition(seededAdminCtx, {
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      action: 'APPROVE',
      amount: '5000.0000',
    });
    expect(approveRes.data.nextStatus).toBe('APPROVED');

    const nonApproverWfMgrCtx: RequestContextData = {
      ...seededAdminCtx,
      email: 'wfmgr@erp.local',
      roleIds: [clerkRoleId],
      roles: ['WF_MANAGER'],
      permissions: [CORE_PERMISSIONS.workflow.manage],
    };

    await expect(
      controller.transition(nonApproverWfMgrCtx, {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        amount: '15000.0000',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('closes WF-REJECT-AMOUNT-BYPASS on PENDING_APPROVAL and handles multi-definition fallbackDef with 0-step defs', async () => {
    const defs = [
      {
        id: 'wf-empty-low',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '1000.0000',
        isActive: true,
      },
      {
        id: 'wf-valid-high',
        companyId,
        docType: 'SALES_INVOICE',
        minAmount: '10000.0000',
        isActive: true,
      },
    ];
    const steps = [
      {
        id: 'st-high-1',
        workflowDefinitionId: 'wf-valid-high',
        stepOrder: 1,
        roleId: managerRoleId,
        requireComment: true,
      },
    ];

    // 1. Omitted amount on PENDING_APPROVAL + REJECT -> 400
    const hOmitted = createWorkflowHarness(defs, steps);
    await expect(
      hOmitted.service.transition(hOmitted.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        actorUserId,
        actorRoleIds: [managerRoleId],
        comment: 'Missing amount',
      }),
    ).rejects.toThrow(BadRequestException);

    // 2. Low amount ('0.0000') + wrong role on REJECT -> 403 (and skips 0-step wf-empty-low!)
    const hWrongRole = createWorkflowHarness(defs, steps);
    await expect(
      hWrongRole.service.transition(hWrongRole.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        actorUserId,
        actorRoleIds: [clerkRoleId],
        amount: '0.0000',
        comment: 'Unauthorized reject',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. Low amount ('0.0000') + valid role + missing required comment on REJECT -> 400
    const hNoComment = createWorkflowHarness(defs, steps);
    await expect(
      hNoComment.service.transition(hNoComment.mockTx, {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        actorUserId,
        actorRoleIds: [managerRoleId],
        amount: '0.0000',
        comment: '   ',
      }),
    ).rejects.toThrow(BadRequestException);

    // 4. Low amount ('0.0000') + valid role + comment on REJECT -> DRAFT, selects wf-valid-high
    const hValidReject = createWorkflowHarness(defs, steps);
    const rejectResult = await hValidReject.service.transition(hValidReject.mockTx, {
      companyId,
      branchId,
      docType: 'SALES_INVOICE',
      docId,
      currentStatus: 'PENDING_APPROVAL',
      action: 'REJECT',
      actorUserId,
      actorRoleIds: [managerRoleId],
      amount: '0.0000',
      comment: 'Rejected with reason',
    });
    expect(rejectResult.nextStatus).toBe('DRAFT');
    expect(rejectResult.nextStep).toBe(0);
    expect(rejectResult.workflowDefinitionId).toBe('wf-valid-high');

    // 5. Multi-definition fallbackDef on APPROVE skips 0-step wf-empty-low and uses wf-valid-high
    const hFallbackApprove = createWorkflowHarness(defs, steps);
    const approveResult = await hFallbackApprove.service.transition(
      hFallbackApprove.mockTx,
      {
        companyId,
        branchId,
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        actorUserId,
        actorRoleIds: [managerRoleId],
        amount: '0.0000',
        comment: 'Approved via fallback',
      },
    );
    expect(approveResult.nextStatus).toBe('APPROVED');
    expect(approveResult.workflowDefinitionId).toBe('wf-valid-high');
  });
});
