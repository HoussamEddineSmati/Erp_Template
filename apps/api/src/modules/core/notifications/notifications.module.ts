import { Module } from '@nestjs/common';
import { NOTIFICATION_DISPATCHER } from './notification-dispatcher.interface';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { SmtpNotificationDispatcher } from './smtp-notification.dispatcher';

@Module({
  controllers: [NotificationsController],
  providers: [
    SmtpNotificationDispatcher,
    {
      provide: NOTIFICATION_DISPATCHER,
      useExisting: SmtpNotificationDispatcher,
    },
    NotificationsService,
  ],
  exports: [NotificationsService, NOTIFICATION_DISPATCHER],
})
export class NotificationsModule {}
