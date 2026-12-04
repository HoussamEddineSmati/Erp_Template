import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  CORE_PERMISSIONS,
  type CreateRoleDto,
  createRoleSchema,
  dataScopeSchema,
  localeSchema,
  MAX_ID_LIST_ITEMS,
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
  type CreateUserCompatInput,
  IamService,
  type UpdateUserInput,
} from './iam.service';

const createUserCompatSchema = z.object({
  companyId: uuidSchema.optional(),
  defaultBranchId: uuidSchema.nullable().optional(),
  branchId: uuidSchema.nullable().optional(),
  email: z.string().trim().email().max(160),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(1).max(200),
  fullNameAr: z.string().trim().min(1).max(200),
  preferredLocale: localeSchema.default('en'),
  roleIds: z.array(uuidSchema).max(MAX_ID_LIST_ITEMS).default([]),
  dataScope: dataScopeSchema.optional(),
});

const updateUserSchema = z.object({
  defaultBranchId: uuidSchema.nullable().optional(),
  fullNameEn: z.string().trim().min(1).max(200).optional(),
  fullNameAr: z.string().trim().min(1).max(200).optional(),
  preferredLocale: localeSchema.optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(uuidSchema).max(MAX_ID_LIST_ITEMS).optional(),
});

@ApiTags('iam')
@ApiBearerAuth()
@Controller('iam')
export class IamController {
  constructor(private readonly iamService: IamService) {}

  @Get('users')
  @RequirePermissions(CORE_PERMISSIONS.iam.userRead)
  async listUsers(@ReqContext() ctx: RequestContextData) {
    const data = await this.iamService.listUsers(ctx);
    return { data };
  }

  @Post('users')
  @RequirePermissions(CORE_PERMISSIONS.iam.userManage)
  async createUser(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createUserCompatSchema))
    body: CreateUserCompatInput,
  ) {
    const data = await this.iamService.createUser(ctx, body);
    return { data };
  }

  @Patch('users/:id')
  @RequirePermissions(CORE_PERMISSIONS.iam.userManage)
  async updateUser(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
    @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserInput,
  ) {
    const data = await this.iamService.updateUser(ctx, id, body);
    return { data };
  }

  @Post('users/:id/unlock')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(CORE_PERMISSIONS.iam.userManage)
  async unlockUser(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.iamService.unlockUser(ctx, id);
    return { data };
  }

  @Get('roles')
  @RequirePermissions(CORE_PERMISSIONS.iam.roleRead)
  async listRoles(@ReqContext() ctx: RequestContextData) {
    const data = await this.iamService.listRoles(ctx);
    return { data };
  }

  @Post('roles')
  @RequirePermissions(CORE_PERMISSIONS.iam.roleManage)
  async createRole(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createRoleSchema)) dto: CreateRoleDto,
  ) {
    const data = await this.iamService.createRole(ctx, dto);
    return { data };
  }

  @Get('permissions')
  @RequirePermissions(CORE_PERMISSIONS.iam.roleRead)
  async listPermissions() {
    const data = await this.iamService.listPermissions();
    return { data };
  }
}
