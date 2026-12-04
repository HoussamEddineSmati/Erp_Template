import {
  Body,
  Controller,
  Delete,
  Get,
  MethodNotAllowedException,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CORE_PERMISSIONS,
  type CreateAccountDto,
  type CreateExchangeRateDto,
  type CreateTaxRateDto,
  uuidSchema,
} from '@erp/shared';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { AccountingConfigService } from './accounting-config.service';
import { AccountingReportsService } from './accounting-reports.service';
import {
  type CreateManualJournalDto,
  type GeneralLedgerQueryDto,
  type ListAccountsQueryDto,
  type ListExchangeRatesQueryDto,
  type ListJournalsQueryDto,
  type ReverseJournalDto,
  type TrialBalanceQueryDto,
  type UpdateAccountDto,
  createAccountSchema,
  createExchangeRateSchema,
  createManualJournalSchema,
  createTaxRateSchema,
  generalLedgerQuerySchema,
  listAccountsQuerySchema,
  listExchangeRatesQuerySchema,
  listIncludeInactiveAccountingQuerySchema,
  listJournalsQuerySchema,
  reverseJournalSchema,
  trialBalanceQuerySchema,
  updateAccountSchema,
} from './accounting.dto';
import { AccountsService } from './accounts.service';
import { PostingEngineService } from './posting-engine.service';

@ApiTags('accounting')
@ApiBearerAuth()
@Controller('accounting')
export class AccountingController {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly accountingConfigService: AccountingConfigService,
    private readonly postingEngineService: PostingEngineService,
    private readonly accountingReportsService: AccountingReportsService,
  ) {}

  @Get(['accounts', 'coa'])
  @RequirePermissions(CORE_PERMISSIONS.accounting.coaRead)
  async listAccounts(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listAccountsQuerySchema))
    query: ListAccountsQueryDto,
  ) {
    const data = await this.accountsService.listAccounts(ctx, query);
    return { data };
  }

  @Get('accounts/tree')
  @RequirePermissions(CORE_PERMISSIONS.accounting.coaRead)
  async getAccountsTree(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listIncludeInactiveAccountingQuerySchema))
    query: { includeInactive: boolean },
  ) {
    const data = await this.accountsService.getAccountsTree(
      ctx,
      query.includeInactive,
    );
    return { data };
  }

  @Post('accounts')
  @RequirePermissions(CORE_PERMISSIONS.accounting.coaManage)
  async createAccount(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createAccountSchema)) dto: CreateAccountDto,
  ) {
    const data = await this.accountsService.createAccount(ctx, dto);
    return { data };
  }

  @Patch('accounts/:id')
  @RequirePermissions(CORE_PERMISSIONS.accounting.coaManage)
  async updateAccount(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateAccountSchema)) dto: UpdateAccountDto,
  ) {
    const data = await this.accountsService.updateAccount(ctx, id, dto);
    return { data };
  }

  @Get('currencies')
  @RequirePermissions(CORE_PERMISSIONS.accounting.currencyRead)
  async listCurrencies(
    @Query(new ZodValidationPipe(listIncludeInactiveAccountingQuerySchema))
    query: { includeInactive: boolean },
  ) {
    const data = await this.accountingConfigService.listCurrencies(
      query.includeInactive,
    );
    return { data };
  }

  @Get('exchange-rates')
  @RequirePermissions(CORE_PERMISSIONS.accounting.currencyRead)
  async listExchangeRates(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listExchangeRatesQuerySchema))
    query: ListExchangeRatesQueryDto,
  ) {
    const data = await this.accountingConfigService.listExchangeRates(
      ctx,
      query,
    );
    return { data };
  }

  @Post('exchange-rates')
  @RequirePermissions(CORE_PERMISSIONS.accounting.currencyManage)
  async createExchangeRate(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createExchangeRateSchema))
    dto: CreateExchangeRateDto,
  ) {
    const data = await this.accountingConfigService.createExchangeRate(
      ctx,
      dto,
    );
    return { data };
  }

  @Get('tax-rates')
  @RequirePermissions(CORE_PERMISSIONS.accounting.taxRead)
  async listTaxRates(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listIncludeInactiveAccountingQuerySchema))
    query: { includeInactive: boolean },
  ) {
    const data = await this.accountingConfigService.listTaxRates(
      ctx,
      query.includeInactive,
    );
    return { data };
  }

  @Post('tax-rates')
  @RequirePermissions(CORE_PERMISSIONS.accounting.taxManage)
  async createTaxRate(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createTaxRateSchema)) dto: CreateTaxRateDto,
  ) {
    const data = await this.accountingConfigService.createTaxRate(ctx, dto);
    return { data };
  }

  @Get('journals')
  @RequirePermissions(CORE_PERMISSIONS.accounting.journalRead)
  async listJournals(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listJournalsQuerySchema))
    query: ListJournalsQueryDto,
  ) {
    const data = await this.postingEngineService.listJournals(ctx, query);
    return { data };
  }

  @Get('journals/:id')
  @RequirePermissions(CORE_PERMISSIONS.accounting.journalRead)
  async getJournalById(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.postingEngineService.getJournalById(ctx, id);
    return { data };
  }

  @Post('journals')
  @RequirePermissions(
    CORE_PERMISSIONS.accounting.journalCreate,
    CORE_PERMISSIONS.accounting.journalPost,
  )
  async createJournal(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createManualJournalSchema))
    dto: CreateManualJournalDto,
  ) {
    const data = await this.postingEngineService.createManualJournal(ctx, dto);
    return { data };
  }

  @Post('journals/:id/reverse')
  @RequirePermissions(CORE_PERMISSIONS.accounting.journalReverse)
  async reverseJournal(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(reverseJournalSchema)) dto: ReverseJournalDto,
  ) {
    const data = await this.postingEngineService.reverseManualJournal(
      ctx,
      id,
      dto,
    );
    return { data };
  }

  @Patch('journals/:id')
  @RequirePermissions(CORE_PERMISSIONS.accounting.journalCreate)
  rejectJournalMutation(): never {
    throw new MethodNotAllowedException(
      'Posted journal entries are immutable and cannot be modified; use POST /accounting/journals/:id/reverse',
    );
  }

  @Delete('journals/:id')
  @RequirePermissions(CORE_PERMISSIONS.accounting.journalCreate)
  rejectJournalDeletion(): never {
    throw new MethodNotAllowedException(
      'Posted journal entries are immutable and cannot be deleted; use POST /accounting/journals/:id/reverse',
    );
  }

  @Get('reports/trial-balance')
  @RequirePermissions(CORE_PERMISSIONS.accounting.reportRead)
  async getTrialBalance(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(trialBalanceQuerySchema))
    query: TrialBalanceQueryDto,
  ) {
    const data = await this.accountingReportsService.getTrialBalance(
      ctx,
      query,
    );
    return { data };
  }

  @Get('reports/general-ledger')
  @RequirePermissions(CORE_PERMISSIONS.accounting.reportRead)
  async getGeneralLedger(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(generalLedgerQuerySchema))
    query: GeneralLedgerQueryDto,
  ) {
    const data = await this.accountingReportsService.getGeneralLedger(
      ctx,
      query,
    );
    return { data };
  }
}
