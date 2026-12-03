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
  type CreateItemCategoryDto,
  type CreateItemDto,
  type CreatePartnerDto,
  type CreateUomDto,
  uuidSchema,
} from '@erp/shared';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CreatePriceListInput,
  type CreateUomConversionInput,
  type ListItemsQueryDto,
  type ListPartnersQueryDto,
  type ListPriceListsQueryDto,
  type UpdateItemCategoryDto,
  type UpdateItemDto,
  type UpdatePartnerDto,
  type UpdatePriceListDto,
  createItemCategorySchema,
  createItemSchema,
  createPartnerSchema,
  createPriceListSchema,
  createUomConversionSchema,
  createUomSchema,
  listIncludeInactiveQuerySchema,
  listItemsQuerySchema,
  listPartnersQuerySchema,
  listPriceListsQuerySchema,
  listUomConversionsQuerySchema,
  updateItemCategorySchema,
  updateItemSchema,
  updatePartnerSchema,
  updatePriceListSchema,
} from './master-data.dto';
import { MasterDataService } from './master-data.service';

@ApiTags('master-data')
@ApiBearerAuth()
@Controller('master-data')
export class MasterDataController {
  constructor(private readonly masterDataService: MasterDataService) {}

  @Get('uoms')
  @RequirePermissions(CORE_PERMISSIONS.masterData.uomRead)
  async listUoms(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listIncludeInactiveQuerySchema))
    query: { includeInactive: boolean },
  ) {
    const data = await this.masterDataService.listUoms(
      ctx,
      query.includeInactive,
    );
    return { data };
  }

  @Post('uoms')
  @RequirePermissions(CORE_PERMISSIONS.masterData.uomManage)
  async createUom(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createUomSchema)) dto: CreateUomDto,
  ) {
    const data = await this.masterDataService.createUom(ctx, dto);
    return { data };
  }

  @Get('uom-conversions')
  @RequirePermissions(CORE_PERMISSIONS.masterData.uomRead)
  async listUomConversions(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listUomConversionsQuerySchema))
    query: { fromUomId?: string; toUomId?: string; includeInactive: boolean },
  ) {
    const data = await this.masterDataService.listUomConversions(ctx, query);
    return { data };
  }

  @Post('uom-conversions')
  @RequirePermissions(CORE_PERMISSIONS.masterData.uomManage)
  async createUomConversion(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createUomConversionSchema))
    dto: CreateUomConversionInput,
  ) {
    const data = await this.masterDataService.createUomConversion(ctx, dto);
    return { data };
  }

  @Get('categories')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemRead)
  async listCategories(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listIncludeInactiveQuerySchema))
    query: { includeInactive: boolean },
  ) {
    const data = await this.masterDataService.listCategories(
      ctx,
      query.includeInactive,
    );
    return { data };
  }

  @Post('categories')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemManage)
  async createCategory(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createItemCategorySchema))
    dto: CreateItemCategoryDto,
  ) {
    const data = await this.masterDataService.createCategory(ctx, dto);
    return { data };
  }

  @Patch('categories/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemManage)
  async updateCategory(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateItemCategorySchema))
    dto: UpdateItemCategoryDto,
  ) {
    const data = await this.masterDataService.updateCategory(ctx, id, dto);
    return { data };
  }

  @Get('items')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemRead)
  async listItems(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listItemsQuerySchema)) query: ListItemsQueryDto,
  ) {
    const data = await this.masterDataService.listItems(ctx, query);
    return { data };
  }

  @Get('items/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemRead)
  async getItemById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.masterDataService.getItemById(ctx, id);
    return { data };
  }

  @Post('items')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemManage)
  async createItem(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createItemSchema)) dto: CreateItemDto,
  ) {
    const data = await this.masterDataService.createItem(ctx, dto);
    return { data };
  }

  @Patch('items/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.itemManage)
  async updateItem(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateItemSchema)) dto: UpdateItemDto,
  ) {
    const data = await this.masterDataService.updateItem(ctx, id, dto);
    return { data };
  }

  @Get('partners')
  @RequirePermissions(CORE_PERMISSIONS.masterData.partnerRead)
  async listPartners(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listPartnersQuerySchema))
    query: ListPartnersQueryDto,
  ) {
    const data = await this.masterDataService.listPartners(ctx, query);
    return { data };
  }

  @Get('partners/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.partnerRead)
  async getPartnerById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.masterDataService.getPartnerById(ctx, id);
    return { data };
  }

  @Post('partners')
  @RequirePermissions(CORE_PERMISSIONS.masterData.partnerManage)
  async createPartner(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createPartnerSchema)) dto: CreatePartnerDto,
  ) {
    const data = await this.masterDataService.createPartner(ctx, dto);
    return { data };
  }

  @Patch('partners/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.partnerManage)
  async updatePartner(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updatePartnerSchema)) dto: UpdatePartnerDto,
  ) {
    const data = await this.masterDataService.updatePartner(ctx, id, dto);
    return { data };
  }

  @Get('price-lists')
  @RequirePermissions(CORE_PERMISSIONS.masterData.priceListRead)
  async listPriceLists(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listPriceListsQuerySchema))
    query: ListPriceListsQueryDto,
  ) {
    const data = await this.masterDataService.listPriceLists(ctx, query);
    return { data };
  }

  @Get('price-lists/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.priceListRead)
  async getPriceListById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.masterDataService.getPriceListById(ctx, id);
    return { data };
  }

  @Post('price-lists')
  @RequirePermissions(CORE_PERMISSIONS.masterData.priceListManage)
  async createPriceList(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createPriceListSchema))
    dto: CreatePriceListInput,
  ) {
    const data = await this.masterDataService.createPriceList(ctx, dto);
    return { data };
  }

  @Patch('price-lists/:id')
  @RequirePermissions(CORE_PERMISSIONS.masterData.priceListManage)
  async updatePriceList(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updatePriceListSchema))
    dto: UpdatePriceListDto,
  ) {
    const data = await this.masterDataService.updatePriceList(ctx, id, dto);
    return { data };
  }
}
