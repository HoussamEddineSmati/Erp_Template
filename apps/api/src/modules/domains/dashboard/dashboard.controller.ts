import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CORE_PERMISSIONS } from '@erp/shared';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequireAnyPermission } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type DashboardSummaryQueryDto,
  dashboardSummaryQuerySchema,
} from './dashboard.dto';
import { DashboardService } from './dashboard.service';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  @ApiQuery({
    name: 'asOf',
    required: false,
    description: 'YYYY-MM-DD, defaults to today (UTC)',
  })
  @ApiQuery({
    name: 'branchId',
    required: false,
    description: 'Optional branch uuid to filter by (must be accessible)',
  })
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationRead,
    CORE_PERMISSIONS.sales.orderRead,
    CORE_PERMISSIONS.sales.deliveryRead,
    CORE_PERMISSIONS.sales.invoiceRead,
    CORE_PERMISSIONS.purchasing.orderRead,
    CORE_PERMISSIONS.purchasing.receiptRead,
    CORE_PERMISSIONS.purchasing.billRead,
    CORE_PERMISSIONS.treasury.accountRead,
    CORE_PERMISSIONS.treasury.paymentRead,
    CORE_PERMISSIONS.inventory.warehouseRead,
    CORE_PERMISSIONS.inventory.ledgerRead,
  )
  async getSummary(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(dashboardSummaryQuerySchema))
    query: DashboardSummaryQueryDto,
  ) {
    const data = await this.dashboardService.getSummary(ctx, query);
    return { data };
  }
}
