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
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import {
  type CreateBankCashAccountBodyDto,
  type CreatePaymentEntryBodyDto,
  type ListBankCashAccountsQueryDto,
  type ListPaymentsQueryDto,
  type PostPaymentEntryDto,
  type ReversePaymentEntryDto,
  type UpdateBankCashAccountDto,
  type UpdatePaymentEntryDto,
  type WorkflowCommentBodyDto,
  createBankCashAccountBodySchema,
  createPaymentEntryBodySchema,
  listBankCashAccountsQuerySchema,
  listPaymentsQuerySchema,
  postPaymentEntrySchema,
  reversePaymentEntrySchema,
  updateBankCashAccountSchema,
  updatePaymentEntrySchema,
  workflowCommentBodySchema,
} from './treasury.dto';
import { TreasuryService } from './treasury.service';

@ApiTags('treasury')
@ApiBearerAuth()
@Controller('treasury')
export class TreasuryController {
  constructor(private readonly treasuryService: TreasuryService) {}

  @Get(['bank-cash-accounts', 'accounts'])
  @RequirePermissions(CORE_PERMISSIONS.treasury.accountRead)
  async listBankCashAccounts(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listBankCashAccountsQuerySchema))
    query: ListBankCashAccountsQueryDto,
  ) {
    const data = await this.treasuryService.listBankCashAccounts(ctx, query);
    return { data };
  }

  @Get(['bank-cash-accounts/:id', 'accounts/:id'])
  @RequirePermissions(CORE_PERMISSIONS.treasury.accountRead)
  async getBankCashAccountById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.treasuryService.getBankCashAccountById(ctx, id);
    return { data };
  }

  @Post(['bank-cash-accounts', 'accounts'])
  @RequirePermissions(CORE_PERMISSIONS.treasury.accountManage)
  async createBankCashAccount(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createBankCashAccountBodySchema))
    dto: CreateBankCashAccountBodyDto,
  ) {
    const data = await this.treasuryService.createBankCashAccount(ctx, dto);
    return { data };
  }

  @Patch(['bank-cash-accounts/:id', 'accounts/:id'])
  @RequirePermissions(CORE_PERMISSIONS.treasury.accountManage)
  async updateBankCashAccount(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateBankCashAccountSchema))
    dto: UpdateBankCashAccountDto,
  ) {
    const data = await this.treasuryService.updateBankCashAccount(ctx, id, dto);
    return { data };
  }

  @Get('payments')
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentRead)
  async listPayments(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listPaymentsQuerySchema))
    query: ListPaymentsQueryDto,
  ) {
    const data = await this.treasuryService.listPayments(ctx, query);
    return { data };
  }

  @Get('payments/:id')
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentRead)
  async getPaymentById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.treasuryService.getPaymentById(ctx, id);
    return { data };
  }

  @Post('payments')
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentCreate)
  async createPayment(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createPaymentEntryBodySchema))
    dto: CreatePaymentEntryBodyDto,
  ) {
    const data = await this.treasuryService.createPayment(ctx, dto);
    return { data };
  }

  @Patch('payments/:id')
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentCreate)
  async updatePayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updatePaymentEntrySchema))
    dto: UpdatePaymentEntryDto,
  ) {
    const data = await this.treasuryService.updatePayment(ctx, id, dto);
    return { data };
  }

  @Post('payments/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentSubmit)
  async submitPayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.treasuryService.submitPayment(ctx, id, dto);
    return { data };
  }

  @Post('payments/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentApprove)
  async approvePayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.treasuryService.approvePayment(ctx, id, dto);
    return { data };
  }

  @Post('payments/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentApprove)
  async rejectPayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(workflowCommentBodySchema))
    dto: WorkflowCommentBodyDto,
  ) {
    const data = await this.treasuryService.rejectPayment(ctx, id, dto);
    return { data };
  }

  @Post('payments/:id/post')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentPost)
  async postPayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(postPaymentEntrySchema))
    dto: PostPaymentEntryDto,
  ) {
    const data = await this.treasuryService.postPayment(ctx, id, dto);
    return { data };
  }

  @Post('payments/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.treasury.paymentReverse)
  async reversePayment(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(reversePaymentEntrySchema))
    dto: ReversePaymentEntryDto,
  ) {
    const data = await this.treasuryService.reversePayment(ctx, id, dto);
    return { data };
  }
}
