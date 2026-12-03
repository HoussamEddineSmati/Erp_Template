import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CORE_PERMISSIONS,
  type CreateWarehouseDto,
  type StockAdjustmentDto,
  type StockTransferDto,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type ListBalancesQueryDto,
  type ListLedgerQueryDto,
  type ListWarehousesQueryDto,
  type ReverseStockVoucherDto,
  type UpdateWarehouseDto,
  createWarehouseSchema,
  listBalancesQuerySchema,
  listLedgerQuerySchema,
  listWarehousesQuerySchema,
  reverseStockVoucherSchema,
  stockAdjustmentSchema,
  stockTransferSchema,
  updateWarehouseSchema,
} from './inventory.dto';
import { StockLedgerService } from './stock-ledger.service';
import { WarehousesService } from './warehouses.service';

const voucherTypeParamSchema = z.string().trim().min(1).max(64);

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(
    private readonly warehousesService: WarehousesService,
    private readonly stockLedgerService: StockLedgerService,
  ) {}

  @Get('warehouses')
  @RequirePermissions(CORE_PERMISSIONS.inventory.warehouseRead)
  async listWarehouses(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listWarehousesQuerySchema))
    query: ListWarehousesQueryDto,
  ) {
    const data = await this.warehousesService.listWarehouses(ctx, query);
    return { data };
  }

  @Post('warehouses')
  @RequirePermissions(CORE_PERMISSIONS.inventory.warehouseManage)
  async createWarehouse(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createWarehouseSchema)) dto: CreateWarehouseDto,
  ) {
    const data = await this.warehousesService.createWarehouse(ctx, dto);
    return { data };
  }

  @Patch('warehouses/:id')
  @RequirePermissions(CORE_PERMISSIONS.inventory.warehouseManage)
  async updateWarehouse(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateWarehouseSchema)) dto: UpdateWarehouseDto,
  ) {
    const data = await this.warehousesService.updateWarehouse(ctx, id, dto);
    return { data };
  }

  @Get('balances')
  @RequirePermissions(CORE_PERMISSIONS.inventory.ledgerRead)
  async listBalances(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listBalancesQuerySchema))
    query: ListBalancesQueryDto,
  ) {
    const data = await this.stockLedgerService.listBalances(ctx, query);
    return { data };
  }

  @Get('ledger')
  @RequirePermissions(CORE_PERMISSIONS.inventory.ledgerRead)
  async listLedger(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listLedgerQuerySchema))
    query: ListLedgerQueryDto,
  ) {
    const data = await this.stockLedgerService.listLedger(ctx, query);
    return { data };
  }

  @Post('adjustments')
  @RequirePermissions(CORE_PERMISSIONS.inventory.ledgerAdjust)
  async createAdjustment(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(stockAdjustmentSchema)) dto: StockAdjustmentDto,
  ) {
    const data = await this.stockLedgerService.createAdjustment(ctx, dto);
    return { data };
  }

  @Post('transfers')
  @RequirePermissions(CORE_PERMISSIONS.inventory.ledgerTransfer)
  async createTransfer(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(stockTransferSchema)) dto: StockTransferDto,
  ) {
    const data = await this.stockLedgerService.createTransfer(ctx, dto);
    return { data };
  }

  @Post('vouchers/:voucherType/:voucherId/reverse')
  @RequirePermissions(CORE_PERMISSIONS.inventory.ledgerAdjust)
  async reverseVoucher(
    @ReqContext() ctx: RequestContextData,
    @Param('voucherType', new ZodValidationPipe(voucherTypeParamSchema))
    voucherType: string,
    @Param('voucherId', new ZodValidationPipe(uuidSchema)) voucherId: string,
    @Body(new ZodValidationPipe(reverseStockVoucherSchema))
    dto: ReverseStockVoucherDto,
  ) {
    const data = await this.stockLedgerService.reverseVoucherEndpoint(
      ctx,
      voucherType,
      voucherId,
      dto,
    );
    return { data };
  }
}
