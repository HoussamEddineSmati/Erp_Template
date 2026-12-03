import type { DocumentAction, DocumentStatus } from '@erp/shared';
import type { ErpTransaction } from '../../../common/db/drizzle.tokens';

export interface WorkflowHookContext {
  companyId: string;
  branchId: string | null;
  docType: string;
  docId: string;
  fromStatus: DocumentStatus;
  toStatus: DocumentStatus;
  actorUserId: string;
  comment?: string;
}

export interface WorkflowHook {
  onBeforeTransition?: (
    tx: ErpTransaction,
    ctx: WorkflowHookContext,
  ) => Promise<void> | void;
  onAfterPost?: (
    tx: ErpTransaction,
    ctx: WorkflowHookContext,
  ) => Promise<void> | void;
  onAfterReverse?: (
    tx: ErpTransaction,
    ctx: WorkflowHookContext,
  ) => Promise<void> | void;
}

export interface WorkflowTransitionInput {
  companyId: string;
  branchId?: string | null;
  docType: string;
  docId: string;
  currentStatus: DocumentStatus;
  currentStep?: number;
  action: DocumentAction;
  actorUserId: string;
  actorRoleIds: string[];
  allowAdminOverride?: boolean;
  amount?: string;
  comment?: string;
}

export interface WorkflowTransitionResult {
  docId: string;
  docType: string;
  previousStatus: DocumentStatus;
  nextStatus: DocumentStatus;
  status: DocumentStatus;
  previousStep: number;
  nextStep: number;
  workflowDefinitionId: string | null;
}

export interface CreateWorkflowInput {
  companyId?: string;
  docType: string;
  nameEn: string;
  nameAr: string;
  minAmount: string;
  isActive: boolean;
  steps: Array<{
    stepOrder: number;
    roleId: string;
    actionLabelEn: string;
    actionLabelAr: string;
    requireComment: boolean;
  }>;
}
