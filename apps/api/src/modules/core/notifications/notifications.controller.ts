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
import { CORE_PERMISSIONS, uuidSchema } from '@erp/shared';
import { z } from 'zod';
import {
  ReqContext,
  type RequestContextData,
} from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../../../common/pipes/zod-validation.pipe';
import { NotificationsService } from './notifications.service';

const createNotificationSchema = z.object({
  userId: uuidSchema,
  titleEn: z.string().trim().min(1).max(200),
  titleAr: z.string().trim().min(1).max(200),
  bodyEn: z.string().trim().min(1).max(2000),
  bodyAr: z.string().trim().min(1).max(2000),
  entityType: z.string().trim().min(1).max(64).optional(),
  entityId: uuidSchema.optional(),
});

const listNotificationsQuerySchema = z.object({
  unreadOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notificationsService: NotificationsService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  @Get()
  @RequirePermissions(CORE_PERMISSIONS.notifications.read)
  async list(
    @ReqContext() ctx: RequestContextData,
    @Query(new ZodValidationPipe(listNotificationsQuerySchema))
    query: { unreadOnly: boolean },
  ) {
    const data = await this.notificationsService.listForUser(
      ctx,
      query.unreadOnly,
    );
    return { data };
  }

  @Post()
  @RequirePermissions(CORE_PERMISSIONS.notifications.manage)
  async create(
    @ReqContext() ctx: RequestContextData,
    @Body(new ZodValidationPipe(createNotificationSchema))
    body: z.infer<typeof createNotificationSchema>,
  ) {
    const data = await this.notificationsService.notifyUser(this.db, {
      companyId: ctx.companyId,
      userId: body.userId,
      titleEn: body.titleEn,
      titleAr: body.titleAr,
      bodyEn: body.bodyEn,
      bodyAr: body.bodyAr,
      entityType: body.entityType ?? null,
      entityId: body.entityId ?? null,
    });
    return { data };
  }

  @Patch('read-all')
  @RequirePermissions(CORE_PERMISSIONS.notifications.read)
  async markAllRead(@ReqContext() ctx: RequestContextData) {
    const data = await this.notificationsService.markAllAsRead(ctx);
    return { data };
  }

  @Patch(':id/read')
  @RequirePermissions(CORE_PERMISSIONS.notifications.read)
  async markRead(
    @ReqContext() ctx: RequestContextData,
    @Param('id', new ZodValidationPipe(uuidSchema)) id: string,
  ) {
    const data = await this.notificationsService.markAsRead(ctx, id);
    return { data };
  }
}
