import crypto from 'node:crypto';
import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  and,
  branches,
  eq,
  inArray,
  permissions,
  rolePermissions,
  roles,
  userRoles,
  users,
} from '@erp/database';
import {
  type DataScope,
  type Locale,
  resolveEffectiveScope,
  uuidSchema,
} from '@erp/shared';
import type { Request } from 'express';
import {
  type RequestContextData,
  requestContextStorage,
} from '../context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../db/drizzle.tokens';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

export interface AccessTokenPayload {
  sub: string;
  companyId: string;
  email: string;
}

export function getJwtAccessSecret(): string {
  return process.env.JWT_ACCESS_SECRET ?? 'dev_erp_jwt_access_secret_change_me';
}

export function getJwtRefreshSecret(): string {
  return process.env.JWT_REFRESH_SECRET ?? 'dev_erp_jwt_refresh_secret_change_me';
}

function readHeader(
  req: Request,
  name: string,
): string | undefined {
  const raw = req.headers[name.toLowerCase()];
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(raw) && raw.length > 0) {
    const first = raw[0]?.trim();
    return first && first.length > 0 ? first : undefined;
  }
  return undefined;
}

function resolveLocale(req: Request, fallback: Locale): Locale {
  const header = readHeader(req, 'accept-language');
  if (!header) {
    return fallback;
  }
  const lower = header.toLowerCase();
  if (lower.startsWith('ar') || lower.includes(',ar')) {
    return 'ar';
  }
  if (lower.startsWith('en') || lower.includes(',en')) {
    return 'en';
  }
  return fallback;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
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

    const authHeader = readHeader(req, 'authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing or invalid Authorization header');
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      throw new UnauthorizedException('Missing bearer token');
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, {
        secret: getJwtAccessSecret(),
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    if (!payload?.sub) {
      throw new UnauthorizedException('Invalid token payload');
    }

    const [user] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, payload.sub))
      .limit(1);

    if (!user || !user.isActive) {
      throw new UnauthorizedException('User account is inactive or missing');
    }

    const headerCompanyId = readHeader(req, 'x-company-id');
    if (headerCompanyId !== undefined) {
      const parsedCompany = uuidSchema.safeParse(headerCompanyId);
      if (!parsedCompany.success) {
        throw new BadRequestException('Invalid X-Company-Id header format');
      }
      if (parsedCompany.data !== user.companyId) {
        throw new ForbiddenException(
          'Cross-company access via X-Company-Id is forbidden',
        );
      }
    }

    const assignedRoleRows = await this.db
      .select({
        roleId: roles.id,
        roleCode: roles.code,
        dataScope: roles.dataScope,
        branchId: userRoles.branchId,
      })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.roleId, roles.id))
      .where(
        and(
          eq(userRoles.userId, user.id),
          eq(userRoles.companyId, user.companyId),
        ),
      );

    const roleIds = Array.from(new Set(assignedRoleRows.map((r) => r.roleId)));
    const roleCodes = Array.from(
      new Set(assignedRoleRows.map((r) => r.roleCode)),
    );
    const scopes: DataScope[] = assignedRoleRows.map((r) => r.dataScope);
    const effectiveScope = resolveEffectiveScope(scopes);

    let permissionCodes: string[] = [];
    if (roleIds.length > 0) {
      const permRows = await this.db
        .select({ code: permissions.code })
        .from(rolePermissions)
        .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
        .where(inArray(rolePermissions.roleId, roleIds));
      permissionCodes = Array.from(new Set(permRows.map((p) => p.code)));
    }

    let allowedBranchIds: string[] | null = null;
    if (effectiveScope === 'BRANCH' || effectiveScope === 'OWN') {
      const explicitBranches = assignedRoleRows
        .map((r) => r.branchId)
        .filter((b): b is string => b !== null);
      if (user.defaultBranchId) {
        explicitBranches.push(user.defaultBranchId);
      }
      allowedBranchIds = Array.from(new Set(explicitBranches));
    }

    const headerBranchId = readHeader(req, 'x-branch-id');
    if (headerBranchId !== undefined) {
      const parsedBranch = uuidSchema.safeParse(headerBranchId);
      if (!parsedBranch.success) {
        throw new BadRequestException('Invalid X-Branch-Id header format');
      }
    }

    let activeBranchId: string | null =
      headerBranchId ?? user.defaultBranchId ?? allowedBranchIds?.[0] ?? null;

    if (activeBranchId !== null) {
      const [branchRow] = await this.db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, activeBranchId),
            eq(branches.companyId, user.companyId),
          ),
        )
        .limit(1);

      if (!branchRow) {
        throw new ForbiddenException(
          'Branch does not exist in user company scope',
        );
      }

      if (
        allowedBranchIds !== null &&
        !allowedBranchIds.includes(activeBranchId)
      ) {
        throw new ForbiddenException(
          'Access to requested branch is denied by user data scope',
        );
      }
    } else if (allowedBranchIds !== null && allowedBranchIds.length === 0) {
      activeBranchId = null;
    }

    const correlationId =
      readHeader(req, 'x-correlation-id') ?? crypto.randomUUID();
    const locale = resolveLocale(req, user.preferredLocale);

    const ctxData: RequestContextData = {
      userId: user.id,
      email: user.email,
      companyId: user.companyId,
      activeBranchId,
      branchId: activeBranchId,
      allowedBranchIds,
      roleIds,
      roles: roleCodes,
      permissions: permissionCodes,
      effectiveScope,
      dataScope: effectiveScope,
      locale,
      correlationId,
      ipAddress: req.ip,
    };

    req.erpContext = ctxData;
    requestContextStorage.enterWith(ctxData);

    return true;
  }
}
