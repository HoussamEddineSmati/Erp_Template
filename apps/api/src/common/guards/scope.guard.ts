import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DATA_SCOPE_RANK, type DataScope } from '@erp/shared';
import type { Request } from 'express';
import type { RequestContextData } from '../context/request-context';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

export const MIN_DATA_SCOPE_KEY = 'erp:minDataScope';

export const RequireDataScope = (
  scope: DataScope,
): MethodDecorator & ClassDecorator => SetMetadata(MIN_DATA_SCOPE_KEY, scope);

export interface ScopedRecordRef {
  companyId: string;
  branchId?: string | null;
  createdByUserId?: string | null;
  userId?: string | null;
}

export function assertCompanyAccess(
  ctx: Pick<RequestContextData, 'companyId'>,
  targetCompanyId: string,
): void {
  if (targetCompanyId !== ctx.companyId) {
    throw new ForbiddenException(
      'Cross-company access denied by tenant isolation policy',
    );
  }
}

export function assertBranchAccess(
  ctx: Pick<
    RequestContextData,
    'effectiveScope' | 'activeBranchId' | 'allowedBranchIds'
  >,
  targetBranchId: string | null | undefined,
): void {
  if (ctx.effectiveScope === 'ALL' || ctx.effectiveScope === 'COMPANY') {
    return;
  }
  if (!targetBranchId) {
    throw new ForbiddenException(
      'Branch identifier is required for branch-scoped access',
    );
  }
  const allowed =
    ctx.allowedBranchIds ??
    (ctx.activeBranchId ? [ctx.activeBranchId] : []);
  if (!allowed.includes(targetBranchId)) {
    throw new ForbiddenException(
      'Access to branch outside user data scope is denied',
    );
  }
}

export function assertRecordScope(
  ctx: Pick<
    RequestContextData,
    'userId' | 'companyId' | 'effectiveScope' | 'activeBranchId' | 'allowedBranchIds'
  >,
  record: ScopedRecordRef,
): void {
  assertCompanyAccess(ctx, record.companyId);

  switch (ctx.effectiveScope) {
    case 'ALL':
    case 'COMPANY':
      return;
    case 'BRANCH':
      assertBranchAccess(ctx, record.branchId);
      return;
    case 'OWN': {
      assertBranchAccess(ctx, record.branchId);
      const ownerId = record.createdByUserId ?? record.userId;
      if (!ownerId || ownerId !== ctx.userId) {
        throw new ForbiddenException(
          'Access denied: record belongs to another user (OWN scope)',
        );
      }
      return;
    }
  }
}

@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const req = context.switchToHttp().getRequest<
      Request & { erpContext?: RequestContextData }
    >();
    const ctx = req.erpContext;
    if (!ctx) {
      throw new UnauthorizedException('Authentication context missing');
    }

    const headerCompanyId = req.headers['x-company-id'];
    if (
      typeof headerCompanyId === 'string' &&
      headerCompanyId.trim().length > 0 &&
      headerCompanyId.trim() !== ctx.companyId
    ) {
      throw new ForbiddenException('Cross-company scope mismatch');
    }

    if (
      (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') &&
      ctx.activeBranchId !== null &&
      ctx.allowedBranchIds !== null &&
      !ctx.allowedBranchIds.includes(ctx.activeBranchId)
    ) {
      throw new ForbiddenException('Branch scope mismatch');
    }

    const minScope = this.reflector.getAllAndOverride<DataScope | undefined>(
      MIN_DATA_SCOPE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (minScope && DATA_SCOPE_RANK[ctx.effectiveScope] < DATA_SCOPE_RANK[minScope]) {
      throw new ForbiddenException(
        `Insufficient data scope: requires at least ${minScope}`,
      );
    }

    return true;
  }
}
