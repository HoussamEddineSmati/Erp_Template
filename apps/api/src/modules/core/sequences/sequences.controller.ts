import {
  BadRequestException,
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
  CORE_PERMISSIONS,
  createSequenceSchema,
  isoDateSchema,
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
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CreateSequenceInput,
  SequenceService,
} from './sequences.service';

const createSequenceCompatSchema = createSequenceSchema.extend({
  companyId: uuidSchema.optional(),
});

const nextSequenceRequestSchema = z.object({
  companyId: uuidSchema.optional(),
  docType: z.string().trim().min(1).max(64),
  date: isoDateSchema,
  branchId: uuidSchema.optional(),
});

const listSequencesQuerySchema = z.object({
  branchId: uuidSchema.optional(),
});

@ApiTags('sequences')
@ApiBearerAuth()
@Controller('sequences')
export class SequencesController {
  constructor(
    private readonly sequenceService: SequenceService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.sequences.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listSequencesQuerySchema))
    query: { branchId?: string },
  ) {
    const data = await this.sequenceService.listSequences(ctx, query.branchId);
    return { data };
  }

  @Post()
  @RequirePermissions(CORE_PERMISSIONS.sequences.manage)
  async create(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createSequenceCompatSchema))
    body: CreateSequenceInput,
  ) {
    const data = await this.sequenceService.createSequence(ctx, body);
    return { data };
  }

  @Post('next')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.sequences.manage)
  async next(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(nextSequenceRequestSchema))
    body: { companyId?: string; docType: string; date: string; branchId?: string },
  ) {
    if (body.companyId && body.companyId !== ctx.companyId) {
      throw new ForbiddenException(
        'Cannot allocate sequence for another company',
      );
    }

    const targetBranchId = body.branchId ?? ctx.activeBranchId;
    if (!targetBranchId) {
      throw new BadRequestException(
        'branchId is required when user has no active branch',
      );
    }
    assertBranchAccess(ctx, targetBranchId);

    const data = await withTransaction(this.db, (tx) =>
      this.sequenceService.nextValue(tx, {
        companyId: ctx.companyId,
        branchId: targetBranchId,
        docType: body.docType,
        date: body.date,
      }),
    );

    return { data };
  }
}
