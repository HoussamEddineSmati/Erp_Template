import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  and,
  desc,
  eq,
  notifications,
  users,
} from '@erp/database';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  type DbExecutor,
  DRIZZLE_DB,
  type ErpDatabase,
} from '../../../common/db/drizzle.tokens';
import {
  NOTIFICATION_DISPATCHER,
  type NotificationDispatcher,
} from './notification-dispatcher.interface';

export interface NotifyUserInput {
  companyId: string;
  userId: string;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  entityType?: string | null;
  entityId?: string | null;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    @Inject(NOTIFICATION_DISPATCHER)
    private readonly dispatcher: NotificationDispatcher,
  ) {}

  async notifyUser(
    txOrDb: DbExecutor,
    input: NotifyUserInput,
  ): Promise<typeof notifications.$inferSelect> {
    const [targetUser] = await txOrDb
      .select({ id: users.id })
      .from(users)
      .where(
        and(eq(users.id, input.userId), eq(users.companyId, input.companyId)),
      )
      .limit(1);

    if (!targetUser) {
      throw new NotFoundException(
        `Target user '${input.userId}' not found in company`,
      );
    }

    const [created] = await txOrDb
      .insert(notifications)
      .values({
        companyId: input.companyId,
        userId: input.userId,
        titleEn: input.titleEn,
        titleAr: input.titleAr,
        bodyEn: input.bodyEn,
        bodyAr: input.bodyAr,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
      })
      .returning();

    if (!created) {
      throw new Error('Failed to create notification');
    }

    await this.dispatcher
      .dispatch({
        notificationId: created.id,
        companyId: created.companyId,
        userId: created.userId,
        titleEn: created.titleEn,
        titleAr: created.titleAr,
        bodyEn: created.bodyEn,
        bodyAr: created.bodyAr,
      })
      .catch((err) => {
        this.logger.warn(
          `Non-fatal notification dispatch failure for ${created.id}: ${err instanceof Error ? err.message : 'unknown error'}`,
        );
      });

    return created;
  }

  async listForUser(
    ctx: RequestContextData,
    unreadOnly = false,
  ): Promise<Array<typeof notifications.$inferSelect>> {
    const conditions: NonNullable<Parameters<typeof and>[number]>[] = [
      eq(notifications.companyId, ctx.companyId),
      eq(notifications.userId, ctx.userId),
    ];
    if (unreadOnly) {
      conditions.push(eq(notifications.isRead, false));
    }

    return this.db
      .select()
      .from(notifications)
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
  }

  async markAsRead(
    ctx: RequestContextData,
    id: string,
  ): Promise<typeof notifications.$inferSelect> {
    const [existing] = await this.db
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.id, id),
          eq(notifications.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new NotFoundException('Notification not found');
    }

    if (existing.userId !== ctx.userId) {
      throw new ForbiddenException(
        'Cannot modify another user notification',
      );
    }

    if (existing.isRead) {
      return existing;
    }

    const [updated] = await this.db
      .update(notifications)
      .set({
        isRead: true,
        readAt: new Date(),
      })
      .where(eq(notifications.id, existing.id))
      .returning();

    return updated ?? existing;
  }

  async markAllAsRead(ctx: RequestContextData): Promise<{ updatedCount: number }> {
    const updated = await this.db
      .update(notifications)
      .set({
        isRead: true,
        readAt: new Date(),
      })
      .where(
        and(
          eq(notifications.companyId, ctx.companyId),
          eq(notifications.userId, ctx.userId),
          eq(notifications.isRead, false),
        ),
      )
      .returning({ id: notifications.id });

    return { updatedCount: updated.length };
  }
}
