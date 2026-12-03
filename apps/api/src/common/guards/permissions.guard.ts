import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { hasPermission } from '@erp/shared';
import type { Request } from 'express';
import type { RequestContextData } from '../context/request-context';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  REQUIRED_ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../decorators/require-permissions.decorator';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const requiredAnyPermissions = this.reflector.getAllAndOverride<string[]>(
      REQUIRED_ANY_PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );

    const hasAllRequired =
      Boolean(requiredPermissions) && requiredPermissions.length > 0;
    const hasAnyRequired =
      Boolean(requiredAnyPermissions) && requiredAnyPermissions.length > 0;

    if (!hasAllRequired && !hasAnyRequired) {
      return true;
    }

    const req = context.switchToHttp().getRequest<
      Request & { erpContext?: RequestContextData }
    >();
    const ctx = req.erpContext;
    if (!ctx) {
      throw new UnauthorizedException('Authentication context missing');
    }

    if (hasAllRequired && requiredPermissions) {
      for (const required of requiredPermissions) {
        if (!hasPermission(ctx.permissions, required)) {
          throw new ForbiddenException(
            `Missing required permission: ${required}`,
          );
        }
      }
    }

    if (hasAnyRequired && requiredAnyPermissions) {
      const matched = requiredAnyPermissions.some((required) =>
        hasPermission(ctx.permissions, required),
      );
      if (!matched) {
        throw new ForbiddenException(
          `Missing any required permission: ${requiredAnyPermissions.join(', ')}`,
        );
      }
    }

    return true;
  }
}
