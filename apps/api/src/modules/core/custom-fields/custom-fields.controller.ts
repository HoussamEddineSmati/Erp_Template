import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  boundedRecord,
  CORE_PERMISSIONS,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CreateCustomFieldInput,
  CustomFieldsService,
  type CustomFieldType,
  type UpdateCustomFieldInput,
} from './custom-fields.service';

const MAX_VALIDATION_RULE_KEYS = 50;
const MAX_SELECT_OPTIONS = 500;

const fieldTypeCompatSchema = z
  .string()
  .trim()
  .transform((val) => val.toUpperCase())
  .pipe(z.enum(['TEXT', 'NUMBER', 'DECIMAL', 'DATE', 'BOOLEAN', 'SELECT']));

const createCustomFieldCompatSchema = z
  .object({
    companyId: uuidSchema.optional(),
    entityType: z.string().trim().min(2).max(64),
    fieldKey: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{1,62}$/, 'fieldKey must be snake_case'),
    fieldType: fieldTypeCompatSchema,
    labelEn: z.string().trim().min(1).max(200),
    labelAr: z.string().trim().min(1).max(200),
    isRequired: z.boolean().default(false),
    validationRules: boundedRecord(z.unknown(), MAX_VALIDATION_RULE_KEYS).default({}),
    options: z.array(z.string().trim().min(1).max(200)).max(MAX_SELECT_OPTIONS).optional(),
    sortOrder: z.number().int().min(0).default(0),
  })
  .transform((data): CreateCustomFieldInput => ({
    companyId: data.companyId,
    entityType: data.entityType,
    fieldKey: data.fieldKey,
    fieldType: data.fieldType as CustomFieldType,
    labelEn: data.labelEn,
    labelAr: data.labelAr,
    isRequired: data.isRequired,
    validationRules:
      data.options !== undefined
        ? { ...data.validationRules, options: data.options }
        : data.validationRules,
    sortOrder: data.sortOrder,
  }));

const updateCustomFieldSchema = z.object({
  labelEn: z.string().trim().min(1).max(200).optional(),
  labelAr: z.string().trim().min(1).max(200).optional(),
  isRequired: z.boolean().optional(),
  validationRules: boundedRecord(z.unknown(), MAX_VALIDATION_RULE_KEYS).optional(),
  options: z.array(z.string().trim().min(1).max(200)).max(MAX_SELECT_OPTIONS).optional(),
  sortOrder: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
});

const validateCustomDataSchema = z.object({
  entityType: z.string().trim().min(2).max(64),
  customData: boundedRecord(z.unknown()),
});

const listCustomFieldsQuerySchema = z.object({
  entityType: z.string().trim().min(1).max(64).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

@ApiTags('custom-fields')
@ApiBearerAuth()
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(
    private readonly customFieldsService: CustomFieldsService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.customFields.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listCustomFieldsQuerySchema))
    query: { entityType?: string; includeInactive: boolean },
  ) {
    const data = await this.customFieldsService.listDefinitions(
      ctx,
      query.entityType,
      query.includeInactive,
    );
    return { data };
  }

  @Post()
  @RequirePermissions(CORE_PERMISSIONS.customFields.manage)
  async create(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createCustomFieldCompatSchema))
    body: CreateCustomFieldInput,
  ) {
    const data = await this.customFieldsService.createDefinition(ctx, body);
    return { data };
  }

  @Patch(':id')
  @RequirePermissions(CORE_PERMISSIONS.customFields.manage)
  async update(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateCustomFieldSchema))
    body: UpdateCustomFieldInput,
  ) {
    const data = await this.customFieldsService.updateDefinition(ctx, id, body);
    return { data };
  }

  @Post('validate')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.customFields.read)
  async validate(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(validateCustomDataSchema))
    body: { entityType: string; customData: Record<string, unknown> },
  ) {
    const validated = await this.customFieldsService.validateCustomData(
      this.db,
      ctx.companyId,
      body.entityType,
      body.customData,
    );
    return { data: { valid: true, customData: validated } };
  }
}
