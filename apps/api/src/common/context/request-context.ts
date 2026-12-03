import { AsyncLocalStorage } from 'node:async_hooks';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { DataScope, Locale } from '@erp/shared';

export interface RequestContextData {
  userId: string;
  email: string;
  companyId: string;
  activeBranchId: string | null;
  branchId: string | null;
  allowedBranchIds: string[] | null;
  roleIds: string[];
  roles: string[];
  permissions: string[];
  effectiveScope: DataScope;
  dataScope: DataScope;
  locale: Locale;
  correlationId: string;
  ipAddress?: string;
}

export interface RequestWithContext {
  erpContext?: RequestContextData;
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}

export const requestContextStorage =
  new AsyncLocalStorage<RequestContextData>();

export function getRequestContext(): RequestContextData | undefined {
  return requestContextStorage.getStore();
}

export const ReqContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContextData | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithContext>();
    return req.erpContext ?? requestContextStorage.getStore();
  },
);

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContextData | undefined => {
    const req = ctx.switchToHttp().getRequest<RequestWithContext>();
    return req.erpContext ?? requestContextStorage.getStore();
  },
);
