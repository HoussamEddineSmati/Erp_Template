import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  type LoginDto,
  loginSchema,
  type RefreshTokenDto,
  refreshTokenSchema,
  type SwitchBranchDto,
  switchBranchSchema,
} from '@erp/shared';
import type { Request } from 'express';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { Public } from '../../../common/decorators/public.decorator';
import {
  LoginThrottle,
  RefreshThrottle,
} from '../../../common/throttle/throttle.config';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { IamService } from './iam.service';

const logoutBodySchema = z
  .object({
    refreshToken: z.string().min(20).max(512).optional(),
  })
  .optional()
  .default({});

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly iamService: IamService) {}

  @Public()
  @LoginThrottle()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) dto: LoginDto,
    @Req() req: Request,
  ) {
    const data = await this.iamService.login(dto, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    return { data };
  }

  @Public()
  @RefreshThrottle()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refresh(
    @Body(new ZodValidationPipe(refreshTokenSchema)) dto: RefreshTokenDto,
    @Req() req: Request,
  ) {
    const data = await this.iamService.refresh(dto, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    return { data };
  }

  @ApiBearerAuth()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(logoutBodySchema))
    body: { refreshToken?: string },
  ) {
    const data = await this.iamService.logout(ctx.userId, body?.refreshToken);
    return { data };
  }

  @ApiBearerAuth()
  @Post('switch-branch')
  @HttpCode(HttpStatus.OK)
  async switchBranch(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(switchBranchSchema)) dto: SwitchBranchDto,
  ) {
    const data = await this.iamService.switchBranch(ctx, dto.branchId);
    return { data };
  }

  @ApiBearerAuth()
  @Get('me')
  async me(@ReqContext() ctx: RequestContextData) {
    const data = await this.iamService.getMe(ctx);
    return { data };
  }
}
