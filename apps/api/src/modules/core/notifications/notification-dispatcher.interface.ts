export const NOTIFICATION_DISPATCHER = Symbol('NOTIFICATION_DISPATCHER');

export interface DispatchNotificationPayload {
  notificationId: string;
  companyId: string;
  userId: string;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
}

export interface NotificationDispatcher {
  dispatch(payload: DispatchNotificationPayload): Promise<void>;
}
