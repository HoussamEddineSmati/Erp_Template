import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CORE_PERMISSIONS, uuidSchema } from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { AuditService } from './audit.service';

const isoDateOrDateTimeSchema = z
  .string()
  .trim()
  .refine((val) => {
    if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(val)) {
      return false;
    }
    const parsed = new Date(val);
    return !Number.isNaN(parsed.getTime());
  }, 'Invalid ISO date or timestamp')
  .transform((val) => new Date(val));

const auditQuerySchema = z.object({
  entityId: uuidSchema.optional(),
  entityType: z.string().trim().min(1).max(64).optional(),
  action: z.string().trim().min(1).max(64).optional(),
  from: isoDateOrDateTimeSchema.optional(),
  to: isoDateOrDateTimeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const entityTypeParamSchema = z.string().min(1).max(64);

type AuditQueryDto = z.infer<typeof auditQuerySchema>;

@ApiTags('audit')
@ApiBearerAuth()
@Controller(['audit', 'audit-logs'])
export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.audit.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(auditQuerySchema)) query: AuditQueryDto,
  ) {
    if (query.from && query.to && query.from > query.to) {
      throw new BadRequestException("'from' date must be before or equal to 'to' date");
    }

    const effectiveLimit = query.limit ?? query.pageSize;
    const offset = (query.page - 1) * effectiveLimit;

    const data = await this.auditService.query(ctx, {
      entityId: query.entityId,
      entityType: query.entityType,
      action: query.action,
      from: query.from,
      to: query.to,
      limit: effectiveLimit,
      offset,
    });

    return { data };
  }

  @Get('entity/:entityType/:entityId')
  @RequirePermissions(CORE_PERMISSIONS.audit.read)
  async getEntityHistory(
    @ReqContext() ctx: RequestContextData,
    @Param('entityType', new ZodValidationPipe(entityTypeParamSchema))
    entityType: string,
    @Param('entityId', new ZodValidationPipe(uuidSchema)) entityId: string,
  ) {
    const data = await this.auditService.getEntityHistory(
      ctx,
      entityType,
      entityId,
    );
    return { data };
  }
}
