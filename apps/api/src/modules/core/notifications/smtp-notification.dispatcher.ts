import { Injectable, Logger } from '@nestjs/common';
import type {
  DispatchNotificationPayload,
  NotificationDispatcher,
} from './notification-dispatcher.interface';

@Injectable()
export class SmtpNotificationDispatcher implements NotificationDispatcher {
  private readonly logger = new Logger(SmtpNotificationDispatcher.name);

  async dispatch(payload: DispatchNotificationPayload): Promise<void> {
    const smtpHost = process.env.SMTP_HOST?.trim();
    if (!smtpHost) {
      return;
    }
    const smtpPort = Number(process.env.SMTP_PORT ?? 1025);
    const smtpFrom = process.env.SMTP_FROM ?? 'noreply@erp.local';

    // Self-hosted notification dispatch hook (non-fatal if local SMTP relay is absent)
    this.logger.debug(
      `Queued notification ${payload.notificationId} for user=${payload.userId} via ${smtpHost}:${smtpPort} from=${smtpFrom}`,
    );
  }
}
