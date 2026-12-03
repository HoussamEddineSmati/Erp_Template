import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CORE_PERMISSIONS, uuidSchema } from '@erp/shared';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequireAnyPermission } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CreateSalesDocumentBodyDto,
  type ListSalesDocumentsQueryDto,
  type PostSalesDocumentDto,
  type PrintSalesDocumentQueryDto,
  type ReverseSalesDocumentDto,
  type UpdateSalesDocumentDto,
  type WorkflowCommentBodyDto,
  createSalesDocumentBodySchema,
  listSalesDocumentsQuerySchema,
  postSalesDocumentSchema,
  printSalesDocumentQuerySchema,
  reverseSalesDocumentSchema,
  updateSalesDocumentSchema,
  workflowCommentBodySchema,
} from './sales.dto';
import { SalesService } from './sales.service';

@ApiTags('sales')
@ApiBearerAuth()
@Controller('sales')
export class SalesController {
  constructor(private readonly salesService: SalesService) {}

  @Get('documents')
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationRead,
    CORE_PERMISSIONS.sales.orderRead,
    CORE_PERMISSIONS.sales.deliveryRead,
    CORE_PERMISSIONS.sales.invoiceRead,
  )
  async listDocuments(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listSalesDocumentsQuerySchema))
    query: ListSalesDocumentsQueryDto,
  ) {
    const data = await this.salesService.listDocuments(ctx, query);
    return { data };
  }

  @Get('documents/:id')
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationRead,
    CORE_PERMISSIONS.sales.orderRead,
    CORE_PERMISSIONS.sales.deliveryRead,
    CORE_PERMISSIONS.sales.invoiceRead,
  )
  async getDocumentById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.salesService.getDocumentById(ctx, id);
    return { data };
  }

  @Post('documents')
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceCreate,
  )
  async createDocument(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createSalesDocumentBodySchema))
    dto: CreateSalesDocumentBodyDto,
  ) {
    const data = await this.salesService.createDocument(ctx, dto);
    return { data };
  }

  @Patch('documents/:id')
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceUpdate,
    CORE_PERMISSIONS.sales.invoiceCreate,
  )
  async updateDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateSalesDocumentSchema))
    dto: UpdateSalesDocumentDto,
  ) {
    const data = await this.salesService.updateDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceSubmit,
  )
  async submitDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.salesService.submitDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceApprove,
  )
  async approveDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.salesService.approveDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceApprove,
  )
  async rejectDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.salesService.rejectDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/post')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoicePost,
  )
  async postDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(postSalesDocumentSchema))
    dto: PostSalesDocumentDto,
  ) {
    const data = await this.salesService.postDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.quotationCreate,
    CORE_PERMISSIONS.sales.orderCreate,
    CORE_PERMISSIONS.sales.deliveryPost,
    CORE_PERMISSIONS.sales.invoiceReverse,
  )
  async reverseDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(reverseSalesDocumentSchema))
    dto: ReverseSalesDocumentDto,
  ) {
    const data = await this.salesService.reverseDocument(ctx, id, dto);
    return { data };
  }

  @Get('documents/:id/print')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @RequireAnyPermission(
    CORE_PERMISSIONS.sales.invoicePrint,
    CORE_PERMISSIONS.printing.render,
  )
  async printDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Query(new ZodValidationPipe(printSalesDocumentQuerySchema))
    query: PrintSalesDocumentQueryDto,
  ): Promise<string> {
    return this.salesService.renderDocumentPrintHtml(ctx, id, query.locale);
  }
}
