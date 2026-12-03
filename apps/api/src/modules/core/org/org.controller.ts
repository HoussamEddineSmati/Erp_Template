import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CORE_PERMISSIONS,
  type CreateBranchDto,
  createBranchSchema,
  type CreateCompanyDto,
  createCompanySchema,
  isoDateSchema,
  type UpdateFiscalPeriodStatusDto,
  updateFiscalPeriodStatusSchema,
  uuidSchema,
} from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { RequireDataScope } from '../../../common/guards/scope.guard';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { type CreateFiscalYearInput, OrgService } from './org.service';

const createFiscalYearCompatSchema = z
  .object({
    companyId: uuidSchema.optional(),
    code: z.string().trim().min(2).max(32).optional(),
    name: z.string().trim().min(1).max(200).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    autoGenerateMonthlyPeriods: z.boolean().default(true),
  })
  .superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'endDate must be on or after startDate',
        path: ['endDate'],
      });
    }
    const resolvedCode = data.code ?? data.name;
    if (!resolvedCode || resolvedCode.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'code or name (min 2 chars) is required',
        path: ['code'],
      });
    }
    if (!data.nameEn && !data.name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'nameEn or name is required',
        path: ['nameEn'],
      });
    }
  })
  .transform((data): CreateFiscalYearInput => {
    const code = (data.code ?? data.name ?? '').slice(0, 32);
    const nameEn = data.nameEn ?? data.name ?? code;
    const nameAr = data.nameAr ?? data.name ?? nameEn;
    return {
      companyId: data.companyId,
      code,
      nameEn,
      nameAr,
      startDate: data.startDate,
      endDate: data.endDate,
      autoGenerateMonthlyPeriods: data.autoGenerateMonthlyPeriods,
    };
  });

const fiscalPeriodListQuerySchema = z.object({
  fiscalYearId: uuidSchema.optional(),
});

const fiscalPeriodResolveQuerySchema = z.object({
  date: isoDateSchema,
});

@ApiTags('org')
@ApiBearerAuth()
@Controller('org')
export class OrgController {
  constructor(
    private readonly orgService: OrgService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  @Get('companies')
  @RequirePermissions(CORE_PERMISSIONS.org.companyRead)
  async listCompanies(@ReqContext() ctx: RequestContextData) {
    const data = await this.orgService.listCompanies(ctx);
    return { data };
  }

  @Post('companies')
  @RequireDataScope('ALL')
  @RequirePermissions(CORE_PERMISSIONS.org.companyManage)
  async createCompany(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createCompanySchema)) dto: CreateCompanyDto,
  ) {
    const data = await this.orgService.createCompany(ctx, dto);
    return { data };
  }

  @Get('branches')
  @RequirePermissions(CORE_PERMISSIONS.org.branchRead)
  async listBranches(@ReqContext() ctx: RequestContextData) {
    const data = await this.orgService.listBranches(ctx);
    return { data };
  }

  @Post('branches')
  @RequirePermissions(CORE_PERMISSIONS.org.branchManage)
  async createBranch(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createBranchSchema)) dto: CreateBranchDto,
  ) {
    const data = await this.orgService.createBranch(ctx, dto);
    return { data };
  }

  @Get('fiscal-years')
  @RequirePermissions(CORE_PERMISSIONS.org.fiscalRead)
  async listFiscalYears(@ReqContext() ctx: RequestContextData) {
    const data = await this.orgService.listFiscalYears(ctx);
    return { data };
  }

  @Post('fiscal-years')
  @RequirePermissions(CORE_PERMISSIONS.org.fiscalManage)
  async createFiscalYear(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createFiscalYearCompatSchema))
    input: CreateFiscalYearInput,
  ) {
    const data = await this.orgService.createFiscalYear(ctx, input);
    return { data };
  }

  @Get('fiscal-periods')
  @RequirePermissions(CORE_PERMISSIONS.org.fiscalRead)
  async listFiscalPeriods(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(fiscalPeriodListQuerySchema))
    query: { fiscalYearId?: string },
  ) {
    const data = await this.orgService.listFiscalPeriods(
      ctx,
      query.fiscalYearId,
    );
    return { data };
  }

  @Get('fiscal-periods/resolve')
  @RequirePermissions(CORE_PERMISSIONS.org.fiscalRead)
  async resolveFiscalPeriod(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(fiscalPeriodResolveQuerySchema))
    query: { date: string },
  ) {
    const data = await this.orgService.requireOpenFiscalPeriod(
      this.db,
      ctx.companyId,
      query.date,
    );
    return { data };
  }

  @Patch('fiscal-periods/:id/status')
  @RequirePermissions(CORE_PERMISSIONS.org.fiscalManage)
  async updateFiscalPeriodStatus(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateFiscalPeriodStatusSchema))
    dto: UpdateFiscalPeriodStatusDto,
  ) {
    const data = await this.orgService.updateFiscalPeriodStatus(
      ctx,
      id,
      dto.status,
    );
    return { data };
  }
}
