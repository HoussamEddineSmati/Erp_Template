import { z } from 'zod';
import {
  localeSchema,
  nonNegativeMoneySchema,
  uuidSchema,
  boundedRecord,
  MAX_ID_LIST_ITEMS,
  MAX_WORKFLOW_STEPS,
} from './common.dto';

export const createSequenceSchema = z.object({
  branchId: uuidSchema,
  docType: z.string().trim().min(2).max(64),
  fiscalYear: z.number().int().min(2000).max(2100),
  prefix: z.string().trim().min(1).max(32),
  nextNumber: z.number().int().min(1).default(1),
  padding: z.number().int().min(1).max(12).default(5),
});

export const workflowStepInputSchema = z.object({
  stepOrder: z.number().int().min(1),
  roleId: uuidSchema,
  actionLabelEn: z.string().trim().min(1).max(160),
  actionLabelAr: z.string().trim().min(1).max(160),
  requireComment: z.boolean().default(false),
});

export const createWorkflowDefinitionSchema = z.object({
  docType: z.string().trim().min(2).max(64),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  minAmount: nonNegativeMoneySchema.default('0.0000'),
  isActive: z.boolean().default(true),
  steps: z.array(workflowStepInputSchema).min(1).max(MAX_WORKFLOW_STEPS),
});

export const workflowTransitionSchema = z.object({
  action: z.enum(['SUBMIT', 'APPROVE', 'REJECT', 'POST', 'REVERSE']),
  comment: z.string().trim().max(500).optional(),
});

export const customFieldTypeSchema = z.enum([
  'TEXT',
  'NUMBER',
  'DECIMAL',
  'DATE',
  'BOOLEAN',
  'SELECT',
]);

export const createCustomFieldDefinitionSchema = z.object({
  entityType: z.string().trim().min(2).max(64),
  fieldKey: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,62}$/, 'fieldKey must be snake_case'),
  fieldType: customFieldTypeSchema,
  labelEn: z.string().trim().min(1).max(200),
  labelAr: z.string().trim().min(1).max(200),
  isRequired: z.boolean().default(false),
  validationRules: boundedRecord(z.unknown()).default({}),
  sortOrder: z.number().int().min(0).default(0),
});

export const dataScopeSchema = z.enum(['ALL', 'COMPANY', 'BRANCH', 'OWN']);

export const createRoleSchema = z.object({
  code: z.string().trim().min(2).max(64),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  dataScope: dataScopeSchema.default('BRANCH'),
  permissionIds: z.array(uuidSchema).max(MAX_ID_LIST_ITEMS).default([]),
});

export const createUserSchema = z.object({
  defaultBranchId: uuidSchema.nullable().optional(),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(1).max(200),
  fullNameAr: z.string().trim().min(1).max(200),
  preferredLocale: localeSchema.default('en'),
  roleIds: z.array(uuidSchema).min(1).max(MAX_ID_LIST_ITEMS),
});

export type CreateSequenceDto = z.infer<typeof createSequenceSchema>;
export type CreateWorkflowDefinitionDto = z.infer<typeof createWorkflowDefinitionSchema>;
export type WorkflowTransitionDto = z.infer<typeof workflowTransitionSchema>;
export type CreateCustomFieldDefinitionDto = z.infer<typeof createCustomFieldDefinitionSchema>;
export type CreateRoleDto = z.infer<typeof createRoleSchema>;
export type CreateUserDto = z.infer<typeof createUserSchema>;
