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
  customFieldDefinitions,
  eq,
} from '@erp/database';
import { isoDateSchema, toDecimal } from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import { AuditService } from '../audit/audit.service';

export type CustomFieldType =
  | 'TEXT'
  | 'NUMBER'
  | 'DECIMAL'
  | 'DATE'
  | 'BOOLEAN'
  | 'SELECT';

export interface CreateCustomFieldInput {
  companyId?: string;
  entityType: string;
  fieldKey: string;
  fieldType: CustomFieldType;
  labelEn: string;
  labelAr: string;
  isRequired: boolean;
  validationRules: Record<string, unknown>;
  sortOrder: number;
}

export interface UpdateCustomFieldInput {
  labelEn?: string;
  labelAr?: string;
  isRequired?: boolean;
  validationRules?: Record<string, unknown>;
  options?: string[];
  sortOrder?: number;
  isActive?: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value)
  );
}

function parseRuleDecimal(raw: unknown, label: string) {
  const isValidFormat =
    (typeof raw === 'number' && Number.isFinite(raw)) ||
    (typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim()));
  if (!isValidFormat) {
    throw new BadRequestException(`${label} must be a valid finite number`);
  }
  const normalized = typeof raw === 'string' ? raw.trim() : (raw as number);
  try {
    return toDecimal(normalized);
  } catch {
    throw new BadRequestException(`${label} must be a valid finite number`);
  }
}

function validateFieldDefinitionRules(
  fieldType: CustomFieldType,
  rules: Record<string, unknown>,
): void {
  if (fieldType === 'SELECT') {
    if (
      !Array.isArray(rules.options) ||
      rules.options.length === 0 ||
      !rules.options.every(
        (o) => typeof o === 'string' && o.trim().length > 0,
      )
    ) {
      throw new BadRequestException(
        'SELECT custom field requires a non-empty options array of non-empty strings',
      );
    }
  }

  if (fieldType === 'TEXT') {
    if (rules.minLength !== undefined) {
      if (
        typeof rules.minLength !== 'number' ||
        !Number.isInteger(rules.minLength) ||
        rules.minLength < 0
      ) {
        throw new BadRequestException(
          'validationRules.minLength must be a non-negative integer',
        );
      }
    }
    if (rules.maxLength !== undefined) {
      if (
        typeof rules.maxLength !== 'number' ||
        !Number.isInteger(rules.maxLength) ||
        rules.maxLength < 0
      ) {
        throw new BadRequestException(
          'validationRules.maxLength must be a non-negative integer',
        );
      }
    }
    if (
      typeof rules.minLength === 'number' &&
      typeof rules.maxLength === 'number' &&
      rules.minLength > rules.maxLength
    ) {
      throw new BadRequestException(
        'validationRules.minLength cannot exceed validationRules.maxLength',
      );
    }
  }

  if (fieldType === 'NUMBER' || fieldType === 'DECIMAL') {
    const minDec =
      rules.min !== undefined
        ? parseRuleDecimal(rules.min, 'validationRules.min')
        : null;
    const maxDec =
      rules.max !== undefined
        ? parseRuleDecimal(rules.max, 'validationRules.max')
        : null;
    if (minDec !== null && maxDec !== null && minDec.gt(maxDec)) {
      throw new BadRequestException(
        'validationRules.min cannot exceed validationRules.max',
      );
    }
    if (
      fieldType === 'NUMBER' &&
      rules.integerOnly !== undefined &&
      typeof rules.integerOnly !== 'boolean'
    ) {
      throw new BadRequestException(
        'validationRules.integerOnly must be a boolean',
      );
    }
  }

  if (rules.pattern !== undefined) {
    if (typeof rules.pattern !== 'string') {
      throw new BadRequestException('validationRules.pattern must be a string');
    }
    try {
      new RegExp(rules.pattern);
    } catch {
      throw new BadRequestException(
        'validationRules.pattern must be a valid regular expression',
      );
    }
  }
}

export interface ValidateCustomDataOptions {
  allowUnknownKeys?: boolean;
}

@Injectable()
export class CustomFieldsService {
  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly auditService: AuditService,
  ) {}

  async validateCustomData(
    txOrDb: DbExecutor,
    companyId: string,
    entityType: string,
    customData: Record<string, unknown>,
    options?: ValidateCustomDataOptions,
  ): Promise<Record<string, unknown>>;
  async validateCustomData(
    companyId: string,
    entityType: string,
    customData: Record<string, unknown>,
    options?: ValidateCustomDataOptions,
  ): Promise<Record<string, unknown>>;
  async validateCustomData(
    arg1: DbExecutor | string,
    arg2: string,
    arg3: string | Record<string, unknown>,
    arg4?: Record<string, unknown> | ValidateCustomDataOptions,
    arg5?: ValidateCustomDataOptions,
  ): Promise<Record<string, unknown>> {
    const isDbOmitted = typeof arg1 === 'string';
    const dbExec: DbExecutor = isDbOmitted ? this.db : arg1;
    const companyId: string = isDbOmitted ? arg1 : arg2;
    const entityType: string = isDbOmitted ? arg2 : (arg3 as string);
    const customData: unknown = isDbOmitted ? arg3 : arg4;
    const options: ValidateCustomDataOptions | undefined = isDbOmitted
      ? (arg4 as ValidateCustomDataOptions | undefined)
      : arg5;
    const allowUnknownKeys = options?.allowUnknownKeys === true;

    if (!isPlainObject(customData)) {
      throw new BadRequestException('customData must be a JSON object');
    }

    const defs = await dbExec
      .select()
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.companyId, companyId),
          eq(customFieldDefinitions.entityType, entityType),
          eq(customFieldDefinitions.isActive, true),
        ),
      )
      .orderBy(asc(customFieldDefinitions.sortOrder));

    const defByKey = new Map(defs.map((d) => [d.fieldKey, d]));
    const errors: Array<{ fieldKey: string; message: string }> = [];

    if (!allowUnknownKeys) {
      for (const key of Object.keys(customData)) {
        if (!defByKey.has(key)) {
          errors.push({
            fieldKey: key,
            message: `Unknown or inactive custom field '${key}' for entityType '${entityType}'`,
          });
        }
      }
    }

    for (const def of defs) {
      const value = customData[def.fieldKey];
      const isMissing =
        value === undefined ||
        value === null ||
        (typeof value === 'string' && value.trim() === '');

      if (isMissing) {
        if (def.isRequired) {
          errors.push({
            fieldKey: def.fieldKey,
            message: `Custom field '${def.fieldKey}' is required`,
          });
        }
        continue;
      }

      const rules = def.validationRules ?? {};
      switch (def.fieldType) {
        case 'TEXT': {
          if (typeof value !== 'string') {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be a string`,
            });
            break;
          }
          if (
            typeof rules.minLength === 'number' &&
            value.length < rules.minLength
          ) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' length must be >= ${rules.minLength}`,
            });
          }
          if (
            typeof rules.maxLength === 'number' &&
            value.length > rules.maxLength
          ) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' length must be <= ${rules.maxLength}`,
            });
          }
          if (typeof rules.pattern === 'string') {
            let regex: RegExp;
            try {
              regex = new RegExp(rules.pattern);
            } catch {
              throw new BadRequestException(
                `Custom field '${def.fieldKey}' has an invalid regex pattern`,
              );
            }
            if (!regex.test(value)) {
              errors.push({
                fieldKey: def.fieldKey,
                message: `Custom field '${def.fieldKey}' does not match required pattern`,
              });
            }
          }
          break;
        }
        case 'NUMBER': {
          const isValidNum =
            (typeof value === 'number' && Number.isFinite(value)) ||
            (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()));
          if (!isValidNum) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be a valid number`,
            });
            break;
          }
          const dec = toDecimal(value as number | string);
          if (rules.integerOnly === true && !dec.isInteger()) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be an integer`,
            });
          }
          if (rules.min !== undefined) {
            const minDec = parseRuleDecimal(
              rules.min,
              `Custom field '${def.fieldKey}' validationRules.min`,
            );
            if (dec.lt(minDec)) {
              errors.push({
                fieldKey: def.fieldKey,
                message: `Custom field '${def.fieldKey}' must be >= ${String(rules.min)}`,
              });
            }
          }
          if (rules.max !== undefined) {
            const maxDec = parseRuleDecimal(
              rules.max,
              `Custom field '${def.fieldKey}' validationRules.max`,
            );
            if (dec.gt(maxDec)) {
              errors.push({
                fieldKey: def.fieldKey,
                message: `Custom field '${def.fieldKey}' must be <= ${String(rules.max)}`,
              });
            }
          }
          break;
        }
        case 'DECIMAL': {
          const isValidDec =
            (typeof value === 'number' && Number.isFinite(value)) ||
            (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim()));
          if (!isValidDec) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be a valid decimal`,
            });
            break;
          }
          const dec = toDecimal(value as number | string);
          if (rules.min !== undefined) {
            const minDec = parseRuleDecimal(
              rules.min,
              `Custom field '${def.fieldKey}' validationRules.min`,
            );
            if (dec.lt(minDec)) {
              errors.push({
                fieldKey: def.fieldKey,
                message: `Custom field '${def.fieldKey}' must be >= ${String(rules.min)}`,
              });
            }
          }
          if (rules.max !== undefined) {
            const maxDec = parseRuleDecimal(
              rules.max,
              `Custom field '${def.fieldKey}' validationRules.max`,
            );
            if (dec.gt(maxDec)) {
              errors.push({
                fieldKey: def.fieldKey,
                message: `Custom field '${def.fieldKey}' must be <= ${String(rules.max)}`,
              });
            }
          }
          break;
        }
        case 'DATE': {
          if (typeof value !== 'string' || !isoDateSchema.safeParse(value).success) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be a valid YYYY-MM-DD calendar date`,
            });
          }
          break;
        }
        case 'BOOLEAN': {
          if (typeof value !== 'boolean') {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be a boolean`,
            });
          }
          break;
        }
        case 'SELECT': {
          const options = Array.isArray(rules.options)
            ? rules.options.filter(
                (o): o is string => typeof o === 'string' && o.trim().length > 0,
              )
            : [];
          if (options.length === 0) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' has no valid SELECT options configured`,
            });
          } else if (typeof value !== 'string' || !options.includes(value)) {
            errors.push({
              fieldKey: def.fieldKey,
              message: `Custom field '${def.fieldKey}' must be one of [${options.join(', ')}]`,
            });
          }
          break;
        }
      }
    }

    if (errors.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        message: 'Custom field validation failed',
        error: 'Bad Request',
        errors,
      });
    }

    return customData;
  }

  async listDefinitions(
    ctx: RequestContextData,
    entityType?: string,
    includeInactive = false,
  ) {
    const conditions = [eq(customFieldDefinitions.companyId, ctx.companyId)];
    if (entityType) {
      conditions.push(eq(customFieldDefinitions.entityType, entityType));
    }
    if (!includeInactive) {
      conditions.push(eq(customFieldDefinitions.isActive, true));
    }

    return this.db
      .select()
      .from(customFieldDefinitions)
      .where(and(...conditions))
      .orderBy(
        asc(customFieldDefinitions.entityType),
        asc(customFieldDefinitions.sortOrder),
        asc(customFieldDefinitions.fieldKey),
      );
  }

  async createDefinition(
    ctx: RequestContextData,
    input: CreateCustomFieldInput,
  ) {
    if (input.companyId && input.companyId !== ctx.companyId) {
      throw new ForbiddenException(
        'Cannot create custom field definition for another company',
      );
    }

    validateFieldDefinitionRules(input.fieldType, input.validationRules);

    const [existing] = await this.db
      .select({ id: customFieldDefinitions.id })
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.companyId, ctx.companyId),
          eq(customFieldDefinitions.entityType, input.entityType),
          eq(customFieldDefinitions.fieldKey, input.fieldKey),
        ),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(
        `Custom field '${input.fieldKey}' already exists for entityType '${input.entityType}'`,
      );
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(customFieldDefinitions)
        .values({
          companyId: ctx.companyId,
          entityType: input.entityType,
          fieldKey: input.fieldKey,
          fieldType: input.fieldType,
          labelEn: input.labelEn,
          labelAr: input.labelAr,
          isRequired: input.isRequired,
          validationRules: input.validationRules,
          sortOrder: input.sortOrder,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create custom field definition');
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'custom_field_definition',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          entityType: created.entityType,
          fieldKey: created.fieldKey,
          fieldType: created.fieldType,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateDefinition(
    ctx: RequestContextData,
    id: string,
    input: UpdateCustomFieldInput,
  ) {
    const [existing] = await this.db
      .select()
      .from(customFieldDefinitions)
      .where(
        and(
          eq(customFieldDefinitions.id, id),
          eq(customFieldDefinitions.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Custom field definition not found');
    }

    let nextRules = input.validationRules ?? existing.validationRules;
    if (input.options !== undefined) {
      nextRules = { ...nextRules, options: input.options };
    }
    validateFieldDefinitionRules(existing.fieldType, nextRules);

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(customFieldDefinitions)
        .set({
          ...(input.labelEn !== undefined ? { labelEn: input.labelEn } : {}),
          ...(input.labelAr !== undefined ? { labelAr: input.labelAr } : {}),
          ...(input.isRequired !== undefined
            ? { isRequired: input.isRequired }
            : {}),
          validationRules: nextRules,
          ...(input.sortOrder !== undefined
            ? { sortOrder: input.sortOrder }
            : {}),
          ...(input.isActive !== undefined
            ? { isActive: input.isActive }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(customFieldDefinitions.id, existing.id))
        .returning();

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'custom_field_definition',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          labelEn: existing.labelEn,
          isActive: existing.isActive,
        },
        afterData: {
          labelEn: updated?.labelEn,
          isActive: updated?.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }
}
