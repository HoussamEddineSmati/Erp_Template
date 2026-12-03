import {
  Body,
  Controller,
  Get,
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
  type CreatePurchaseDocumentBodyDto,
  type ListPurchaseDocumentsQueryDto,
  type PostPurchaseDocumentDto,
  type ReversePurchaseDocumentDto,
  type UpdatePurchaseDocumentDto,
  type WorkflowCommentBodyDto,
  createPurchaseDocumentBodySchema,
  listPurchaseDocumentsQuerySchema,
  postPurchaseDocumentSchema,
  reversePurchaseDocumentSchema,
  updatePurchaseDocumentSchema,
  workflowCommentBodySchema,
} from './purchasing.dto';
import { PurchasingService } from './purchasing.service';

@ApiTags('purchasing')
@ApiBearerAuth()
@Controller('purchasing')
export class PurchasingController {
  constructor(private readonly purchasingService: PurchasingService) {}

  @Get('documents')
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderRead,
    CORE_PERMISSIONS.purchasing.receiptRead,
    CORE_PERMISSIONS.purchasing.billRead,
  )
  async listDocuments(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listPurchaseDocumentsQuerySchema))
    query: ListPurchaseDocumentsQueryDto,
  ) {
    const data = await this.purchasingService.listDocuments(ctx, query);
    return { data };
  }

  @Get('documents/:id')
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderRead,
    CORE_PERMISSIONS.purchasing.receiptRead,
    CORE_PERMISSIONS.purchasing.billRead,
  )
  async getDocumentById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.purchasingService.getDocumentById(ctx, id);
    return { data };
  }

  @Post('documents')
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderCreate,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billCreate,
  )
  async createDocument(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createPurchaseDocumentBodySchema))
    dto: CreatePurchaseDocumentBodyDto,
  ) {
    const data = await this.purchasingService.createDocument(ctx, dto);
    return { data };
  }

  @Patch('documents/:id')
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderCreate,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billCreate,
  )
  async updateDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updatePurchaseDocumentSchema))
    dto: UpdatePurchaseDocumentDto,
  ) {
    const data = await this.purchasingService.updateDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderCreate,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billSubmit,
  )
  async submitDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.purchasingService.submitDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderApprove,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billApprove,
  )
  async approveDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.purchasingService.approveDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderApprove,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billApprove,
  )
  async rejectDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.purchasingService.rejectDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/post')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderCreate,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billPost,
  )
  async postDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(postPurchaseDocumentSchema))
    dto: PostPurchaseDocumentDto,
  ) {
    const data = await this.purchasingService.postDocument(ctx, id, dto);
    return { data };
  }

  @Post('documents/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequireAnyPermission(
    CORE_PERMISSIONS.purchasing.orderCreate,
    CORE_PERMISSIONS.purchasing.receiptPost,
    CORE_PERMISSIONS.purchasing.billReverse,
  )
  async reverseDocument(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(reversePurchaseDocumentSchema))
    dto: ReversePurchaseDocumentDto,
  ) {
    const data = await this.purchasingService.reverseDocument(ctx, id, dto);
    return { data };
  }
}
