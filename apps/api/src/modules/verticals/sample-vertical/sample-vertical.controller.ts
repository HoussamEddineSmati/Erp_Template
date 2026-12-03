import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { uuidSchema } from '@erp/shared';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CompleteJobOrderDto,
  type CreateJobOrderBodyDto,
  type ListJobOrdersQueryDto,
  type ReverseJobOrderDto,
  completeJobOrderSchema,
  createJobOrderBodySchema,
  listJobOrdersQuerySchema,
  reverseJobOrderSchema,
} from './sample-vertical.dto';
import { SampleVerticalService } from './sample-vertical.service';

@ApiTags('verticals')
@ApiBearerAuth()
@Controller('verticals/sample/job-orders')
export class SampleVerticalController {
  constructor(private readonly sampleVerticalService: SampleVerticalService) {}

  @Get()
  @RequirePermissions('verticals:job_order:read')
  async listJobOrders(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listJobOrdersQuerySchema))
    query: ListJobOrdersQueryDto,
  ) {
    const data = await this.sampleVerticalService.listJobOrders(ctx, query);
    return { data };
  }

  @Get(':id')
  @RequirePermissions('verticals:job_order:read')
  async getJobOrderById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.sampleVerticalService.getJobOrderById(ctx, id);
    return { data };
  }

  @Post()
  @RequirePermissions('verticals:job_order:create')
  async createJobOrder(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createJobOrderBodySchema))
    dto: CreateJobOrderBodyDto,
  ) {
    const data = await this.sampleVerticalService.createJobOrder(ctx, dto);
    return { data };
  }

  @Post(':id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('verticals:job_order:complete')
  async completeJobOrder(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(completeJobOrderSchema))
    dto: CompleteJobOrderDto,
  ) {
    const data = await this.sampleVerticalService.completeJobOrder(ctx, id, dto);
    return { data };
  }

  @Post(':id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('verticals:job_order:reverse')
  async reverseJobOrder(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(reverseJobOrderSchema))
    dto: ReverseJobOrderDto,
  ) {
    const data = await this.sampleVerticalService.reverseJobOrder(ctx, id, dto);
    return { data };
  }
}
