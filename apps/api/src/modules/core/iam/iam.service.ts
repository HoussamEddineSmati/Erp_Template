import crypto from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import {
  and,
  asc,
  branches,
  eq,
  inArray,
  isNull,
  lte,
  or,
  permissions,
  refreshTokens,
  rolePermissions,
  roles,
  sql,
  userRoles,
  users,
} from '@erp/database';
import {
  type CreateRoleDto,
  DATA_SCOPE_RANK,
  type DataScope,
  hasPermission,
  type LoginDto,
  type RefreshTokenDto,
  resolveEffectiveScope,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import {
  DRIZZLE_DB,
  type ErpDatabase,
  withTransaction,
} from '../../../common/db/drizzle.tokens';
import {
  getJwtAccessSecret,
  getLockoutConfig,
} from '../../../common/config/env';
import { assertBranchAccess } from '../../../common/guards/scope.guard';
import { AuditService } from '../audit/audit.service';
import {
  DUMMY_PASSWORD_HASH,
  lockVetoesSuccess,
  RESET_LOCKOUT_STATE,
} from './login-lockout';

export interface CreateUserCompatInput {
  companyId?: string;
  defaultBranchId?: string | null;
  branchId?: string | null;
  email: string;
  password: string;
  fullNameEn: string;
  fullNameAr: string;
  preferredLocale?: 'en' | 'ar';
  roleIds?: string[];
  dataScope?: DataScope;
}

export interface UpdateUserInput {
  defaultBranchId?: string | null;
  fullNameEn?: string;
  fullNameAr?: string;
  preferredLocale?: 'en' | 'ar';
  isActive?: boolean;
  roleIds?: string[];
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

interface LockedRefreshTokenRow {
  id: string;
  user_id?: string;
  userId?: string;
  token_hash?: string;
  tokenHash?: string;
  expires_at?: Date | string;
  expiresAt?: Date | string;
  revoked_at?: Date | string | null;
  revokedAt?: Date | string | null;
  replaced_by_token_id?: string | null;
  replacedByTokenId?: string | null;
}

function extractRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) {
    return result as T[];
  }
  if (result && typeof result === 'object' && 'rows' in result) {
    const rows = (result as { rows?: unknown }).rows;
    if (Array.isArray(rows)) {
      return rows as T[];
    }
  }
  return [];
}

function parseDurationMs(spec: string | undefined, fallbackMs: number): number {
  if (!spec) {
    return fallbackMs;
  }
  const match = /^(\d+)\s*([smhd])$/i.exec(spec.trim());
  if (!match) {
    return fallbackMs;
  }
  const value = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return value * (multipliers[unit] ?? 1000);
}

@Injectable()
export class IamService {
  private readonly logger = new Logger(IamService.name);

  constructor(
    @Inject(DRIZZLE_DB) private readonly db: ErpDatabase,
    private readonly jwtService: JwtService,
    private readonly auditService: AuditService,
  ) {}

  private async loadUserAuthz(userId: string, companyId: string) {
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
        and(eq(userRoles.userId, userId), eq(userRoles.companyId, companyId)),
      );

    const roleIds = Array.from(new Set(assignedRoleRows.map((r) => r.roleId)));
    const roleCodes = Array.from(
      new Set(assignedRoleRows.map((r) => r.roleCode)),
    );
    const effectiveScope = resolveEffectiveScope(
      assignedRoleRows.map((r) => r.dataScope),
    );

    let permissionCodes: string[] = [];
    if (roleIds.length > 0) {
      const permRows = await this.db
        .select({ code: permissions.code })
        .from(rolePermissions)
        .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
        .where(inArray(rolePermissions.roleId, roleIds));
      permissionCodes = Array.from(new Set(permRows.map((p) => p.code)));
    }

    return {
      roleIds,
      roles: roleCodes,
      permissions: permissionCodes,
      effectiveScope,
    };
  }

  private async signAccessToken(user: {
    id: string;
    companyId: string;
    email: string;
  }): Promise<string> {
    const expiresInSeconds = Math.floor(
      parseDurationMs(process.env.JWT_ACCESS_EXPIRES_IN, 15 * 60_000) / 1000,
    );
    return this.jwtService.signAsync(
      {
        sub: user.id,
        companyId: user.companyId,
        email: user.email,
      },
      {
        secret: getJwtAccessSecret(),
        expiresIn: expiresInSeconds,
      },
    );
  }

  /**
   * Reserves one password attempt for `email` with a SINGLE conditional UPDATE ... RETURNING, BEFORE
   * any bcrypt work: the row lock serialises parallel guesses, so at most `maxFailedAttempts`
   * attempts per lock window can ever reach bcrypt. The counter is incremented (restarting at 1 after
   * an expired lock) and `locked_until` is set when the limit is reached. The WHERE clause only
   * matches existing, active, currently-unlocked accounts; no row means "unknown / inactive /
   * locked", which the caller treats identically (dummy bcrypt + generic 401). The very same
   * statement runs for unknown e-mails (it simply matches nothing), so timing does not depend on
   * whether the account exists.
   */
  private async reserveLoginAttempt(email: string) {
    const config = getLockoutConfig();
    const lockSeconds = config.lockoutMs / 1000;
    const nextCount = sql`(CASE WHEN ${users.lockedUntil} IS NOT NULL THEN 1 ELSE ${users.failedLoginCount} + 1 END)`;
    const [row] = await this.db
      .update(users)
      .set({
        failedLoginCount: nextCount,
        lockedUntil: sql`(CASE WHEN ${nextCount} >= ${config.maxFailedAttempts}::int THEN now() + make_interval(secs => ${lockSeconds}::double precision) ELSE NULL END)`,
      })
      .where(
        and(
          eq(users.email, email),
          eq(users.isActive, true),
          or(isNull(users.lockedUntil), lte(users.lockedUntil, sql`now()`)),
        ),
      )
      .returning();
    if (row?.lockedUntil) {
      this.logger.warn(
        `Account ${row.id} locked until ${row.lockedUntil.toISOString()} after ${row.failedLoginCount} failed/in-flight logins`,
      );
    }
    return row;
  }

  async login(
    dto: LoginDto,
    meta?: { userAgent?: string; ipAddress?: string },
  ) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const user = await this.reserveLoginAttempt(normalizedEmail);

    // Every branch performs exactly one bcrypt comparison and throws the SAME generic 401, so neither
    // timing nor the message reveals whether the e-mail exists, is inactive or is locked.
    if (!user) {
      await bcrypt.compare(dto.password, DUMMY_PASSWORD_HASH);
      throw new UnauthorizedException('Invalid email or password');
    }

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user.passwordHash,
    );
    if (!passwordMatches) {
      // The attempt was already counted by the reservation; nothing else to write.
      throw new UnauthorizedException('Invalid email or password');
    }

    const rawRefreshToken = crypto.randomBytes(48).toString('hex');
    const tokenHash = hashToken(rawRefreshToken);
    const refreshTtlMs = parseDurationMs(
      process.env.JWT_REFRESH_EXPIRES_IN,
      7 * 86_400_000,
    );
    const expiresAt = new Date(Date.now() + refreshTtlMs);

    await withTransaction(this.db, async (tx) => {
      // Re-check under a row lock: parallel wrong guesses may have locked (or an admin deactivated)
      // the account while bcrypt was running. Refuse with the same generic 401 in that case.
      const res = await tx.execute(
        sql`SELECT is_active, locked_until FROM users WHERE id = ${user.id} FOR UPDATE`,
      );
      const current = extractRows<{
        is_active: boolean | null;
        locked_until: Date | string | null;
      }>(res)[0];
      const currentLock =
        current?.locked_until === null || current?.locked_until === undefined
          ? null
          : new Date(current.locked_until);
      if (
        !current ||
        current.is_active === false ||
        lockVetoesSuccess(currentLock, user.lockedUntil ?? null)
      ) {
        throw new UnauthorizedException('Invalid email or password');
      }

      // A successful login resets the pre-incremented attempt (and any lock this attempt set).
      await tx
        .update(users)
        .set({
          lastLoginAt: new Date(),
          updatedAt: new Date(),
          failedLoginCount: RESET_LOCKOUT_STATE.failedLoginCount,
          lockedUntil: RESET_LOCKOUT_STATE.lockedUntil,
        })
        .where(eq(users.id, user.id));

      await tx.insert(refreshTokens).values({
        userId: user.id,
        tokenHash,
        expiresAt,
        userAgent: meta?.userAgent?.slice(0, 255) ?? null,
        ipAddress: meta?.ipAddress?.slice(0, 64) ?? null,
      });
    });

    const authz = await this.loadUserAuthz(user.id, user.companyId);
    const accessToken = await this.signAccessToken(user);

    return {
      accessToken,
      refreshToken: rawRefreshToken,
      companyId: user.companyId,
      branchId: user.defaultBranchId,
      user: {
        id: user.id,
        email: user.email,
        companyId: user.companyId,
        defaultBranchId: user.defaultBranchId,
        branchId: user.defaultBranchId,
        fullNameEn: user.fullNameEn,
        fullNameAr: user.fullNameAr,
        preferredLocale: user.preferredLocale,
        roles: authz.roles,
        roleIds: authz.roleIds,
        permissions: authz.permissions,
        effectiveScope: authz.effectiveScope,
      },
    };
  }

  async refresh(
    dto: RefreshTokenDto,
    meta?: { userAgent?: string; ipAddress?: string },
  ) {
    const incomingHash = hashToken(dto.refreshToken);
    const refreshTtlMs = parseDurationMs(
      process.env.JWT_REFRESH_EXPIRES_IN,
      7 * 86_400_000,
    );

    const rotationResult = await withTransaction(this.db, async (tx) => {
      const lockRes = await tx.execute(
        sql`SELECT id, user_id, token_hash, expires_at, revoked_at, replaced_by_token_id
            FROM refresh_tokens
            WHERE token_hash = ${incomingHash}
            FOR UPDATE`,
      );
      const locked = extractRows<LockedRefreshTokenRow>(lockRes)[0];

      if (!locked) {
        return { status: 'NOT_FOUND' as const };
      }

      const existingUserId = locked.user_id ?? locked.userId;
      const existingExpiresRaw = locked.expires_at ?? locked.expiresAt;
      const existingRevokedAt = locked.revoked_at ?? locked.revokedAt ?? null;
      const existingReplacedBy =
        locked.replaced_by_token_id ?? locked.replacedByTokenId ?? null;

      if (!existingUserId || !existingExpiresRaw) {
        return { status: 'NOT_FOUND' as const };
      }

      if (existingRevokedAt !== null || existingReplacedBy !== null) {
        await tx
          .update(refreshTokens)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(refreshTokens.userId, existingUserId),
              isNull(refreshTokens.revokedAt),
            ),
          );
        return {
          status: 'REUSE_DETECTED' as const,
          userId: existingUserId,
        };
      }

      const expiresAt =
        existingExpiresRaw instanceof Date
          ? existingExpiresRaw
          : new Date(existingExpiresRaw);

      if (expiresAt <= new Date()) {
        return { status: 'EXPIRED' as const };
      }

      const [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, existingUserId))
        .limit(1);

      if (!user || !user.isActive) {
        return { status: 'INACTIVE_USER' as const };
      }

      const nextRawToken = crypto.randomBytes(48).toString('hex');
      const nextHash = hashToken(nextRawToken);
      const nextExpiresAt = new Date(Date.now() + refreshTtlMs);

      const [inserted] = await tx
        .insert(refreshTokens)
        .values({
          userId: user.id,
          tokenHash: nextHash,
          expiresAt: nextExpiresAt,
          userAgent: meta?.userAgent?.slice(0, 255) ?? null,
          ipAddress: meta?.ipAddress?.slice(0, 64) ?? null,
        })
        .returning();

      if (!inserted) {
        throw new Error('Failed to issue rotated refresh token');
      }

      await tx
        .update(refreshTokens)
        .set({
          revokedAt: new Date(),
          replacedByTokenId: inserted.id,
        })
        .where(eq(refreshTokens.id, locked.id));

      return {
        status: 'ROTATED' as const,
        user,
        nextRawToken,
      };
    });

    if (rotationResult.status === 'NOT_FOUND') {
      throw new UnauthorizedException('Invalid refresh token');
    }
    if (rotationResult.status === 'REUSE_DETECTED') {
      throw new UnauthorizedException(
        'Refresh token reuse detected; all active sessions revoked',
      );
    }
    if (rotationResult.status === 'EXPIRED') {
      throw new UnauthorizedException('Refresh token has expired');
    }
    if (rotationResult.status === 'INACTIVE_USER') {
      throw new UnauthorizedException('User account is inactive or missing');
    }

    const accessToken = await this.signAccessToken(rotationResult.user);
    return {
      accessToken,
      refreshToken: rotationResult.nextRawToken,
      companyId: rotationResult.user.companyId,
      branchId: rotationResult.user.defaultBranchId,
    };
  }

  async logout(userId: string, refreshToken?: string): Promise<{ revoked: true }> {
    const now = new Date();
    if (refreshToken) {
      const tokenHash = hashToken(refreshToken);
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userId, userId),
            eq(refreshTokens.tokenHash, tokenHash),
            isNull(refreshTokens.revokedAt),
          ),
        );
    } else {
      await this.db
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(
          and(
            eq(refreshTokens.userId, userId),
            isNull(refreshTokens.revokedAt),
          ),
        );
    }
    return { revoked: true };
  }

  async switchBranch(ctx: RequestContextData, branchId: string) {
    const [branch] = await this.db
      .select()
      .from(branches)
      .where(
        and(eq(branches.id, branchId), eq(branches.companyId, ctx.companyId)),
      )
      .limit(1);

    if (!branch) {
      throw new NotFoundException('Branch not found in active company');
    }

    assertBranchAccess(ctx, branch.id);

    return {
      companyId: ctx.companyId,
      branchId: branch.id,
      activeBranchId: branch.id,
      branchCode: branch.code,
    };
  }

  async getMe(ctx: RequestContextData) {
    const [user] = await this.db
      .select({
        id: users.id,
        email: users.email,
        companyId: users.companyId,
        defaultBranchId: users.defaultBranchId,
        fullNameEn: users.fullNameEn,
        fullNameAr: users.fullNameAr,
        preferredLocale: users.preferredLocale,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.id, ctx.userId))
      .limit(1);

    if (!user) {
      throw new UnauthorizedException('User not found');
    }

    return {
      ...user,
      branchId: ctx.activeBranchId,
      activeBranchId: ctx.activeBranchId,
      roles: ctx.roles,
      roleIds: ctx.roleIds,
      permissions: ctx.permissions,
      effectiveScope: ctx.effectiveScope,
      locale: ctx.locale,
    };
  }

  async listUsers(ctx: RequestContextData) {
    const rows = await this.db
      .select({
        id: users.id,
        companyId: users.companyId,
        defaultBranchId: users.defaultBranchId,
        email: users.email,
        fullNameEn: users.fullNameEn,
        fullNameAr: users.fullNameAr,
        preferredLocale: users.preferredLocale,
        isActive: users.isActive,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
        updatedAt: users.updatedAt,
      })
      .from(users)
      .where(eq(users.companyId, ctx.companyId))
      .orderBy(asc(users.email));

    if (ctx.effectiveScope === 'OWN') {
      return rows.filter((u) => u.id === ctx.userId);
    }
    if (ctx.effectiveScope === 'BRANCH') {
      const allowed =
        ctx.allowedBranchIds ?? (ctx.activeBranchId ? [ctx.activeBranchId] : []);
      if (allowed.length === 0) {
        return [];
      }
      return rows.filter(
        (u) => u.defaultBranchId !== null && allowed.includes(u.defaultBranchId),
      );
    }
    return rows;
  }

  async createUser(ctx: RequestContextData, input: CreateUserCompatInput) {
    if (input.companyId && input.companyId !== ctx.companyId) {
      throw new ForbiddenException('Cannot create user in another company');
    }

    if (
      input.dataScope &&
      DATA_SCOPE_RANK[input.dataScope] > DATA_SCOPE_RANK[ctx.effectiveScope]
    ) {
      throw new ForbiddenException(
        'Cannot assign broader dataScope than active user scope',
      );
    }

    const defaultBranchId =
      input.defaultBranchId !== undefined
        ? input.defaultBranchId
        : (input.branchId ?? null);

    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      assertBranchAccess(ctx, defaultBranchId);
    }

    const normalizedEmail = input.email.trim().toLowerCase();
    const [existing] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existing) {
      throw new ConflictException(`User with email '${normalizedEmail}' already exists`);
    }

    if (defaultBranchId) {
      const [branch] = await this.db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, defaultBranchId),
            eq(branches.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new BadRequestException('Default branch does not belong to company');
      }
    }

    const roleIds = [...new Set(input.roleIds ?? [])];
    if (roleIds.length > 0) {
      const validRoles = await this.db
        .select({ id: roles.id, dataScope: roles.dataScope })
        .from(roles)
        .where(
          and(
            eq(roles.companyId, ctx.companyId),
            inArray(roles.id, roleIds),
          ),
        );
      if (validRoles.length !== roleIds.length) {
        throw new BadRequestException(
          'One or more roleIds do not exist in active company',
        );
      }
      if (
        ctx.effectiveScope !== 'ALL' &&
        validRoles.some(
          (r) => DATA_SCOPE_RANK[r.dataScope] > DATA_SCOPE_RANK[ctx.effectiveScope],
        )
      ) {
        throw new ForbiddenException(
          'Cannot assign role with broader dataScope than active user',
        );
      }
      const assignedPerms = await this.db
        .select({ code: permissions.code })
        .from(rolePermissions)
        .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
        .where(inArray(rolePermissions.roleId, roleIds));
      if (assignedPerms.some((p) => !hasPermission(ctx.permissions, p.code))) {
        throw new ForbiddenException(
          'Cannot assign role granting permissions outside active user permissions',
        );
      }
    }

    const passwordHash = await bcrypt.hash(input.password, 10);

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({
          companyId: ctx.companyId,
          defaultBranchId,
          email: normalizedEmail,
          passwordHash,
          fullNameEn: input.fullNameEn,
          fullNameAr: input.fullNameAr,
          preferredLocale: input.preferredLocale ?? 'en',
        })
        .returning({
          id: users.id,
          companyId: users.companyId,
          defaultBranchId: users.defaultBranchId,
          email: users.email,
          fullNameEn: users.fullNameEn,
          fullNameAr: users.fullNameAr,
          preferredLocale: users.preferredLocale,
          isActive: users.isActive,
          createdAt: users.createdAt,
        });

      if (!created) {
        throw new Error('Failed to create user');
      }

      if (roleIds.length > 0) {
        await tx.insert(userRoles).values(
          roleIds.map((roleId) => ({
            userId: created.id,
            roleId,
            companyId: ctx.companyId,
            branchId: defaultBranchId,
          })),
        );
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: defaultBranchId,
        actorUserId: ctx.userId,
        entityType: 'user',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          email: created.email,
          fullNameEn: created.fullNameEn,
          roleIds,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async updateUser(
    ctx: RequestContextData,
    userId: string,
    input: UpdateUserInput,
  ) {
    const [existing] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.companyId, ctx.companyId)))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('User not found');
    }

    if (ctx.effectiveScope === 'OWN' && existing.id !== ctx.userId) {
      throw new ForbiddenException('Cannot modify another user under OWN scope');
    }
    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      assertBranchAccess(ctx, existing.defaultBranchId);
      if (input.defaultBranchId !== undefined) {
        assertBranchAccess(ctx, input.defaultBranchId);
      }
    }

    if (input.defaultBranchId) {
      const [branch] = await this.db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.id, input.defaultBranchId),
            eq(branches.companyId, ctx.companyId),
          ),
        )
        .limit(1);
      if (!branch) {
        throw new BadRequestException('Branch does not belong to company');
      }
    }

    const roleIds = input.roleIds ? [...new Set(input.roleIds)] : undefined;
    if (roleIds && roleIds.length > 0) {
      const validRoles = await this.db
        .select({ id: roles.id, dataScope: roles.dataScope })
        .from(roles)
        .where(
          and(
            eq(roles.companyId, ctx.companyId),
            inArray(roles.id, roleIds),
          ),
        );
      if (validRoles.length !== roleIds.length) {
        throw new BadRequestException('Invalid roleIds for company');
      }
      if (
        ctx.effectiveScope !== 'ALL' &&
        validRoles.some(
          (r) => DATA_SCOPE_RANK[r.dataScope] > DATA_SCOPE_RANK[ctx.effectiveScope],
        )
      ) {
        throw new ForbiddenException(
          'Cannot assign role with broader dataScope than active user',
        );
      }
      const assignedPerms = await this.db
        .select({ code: permissions.code })
        .from(rolePermissions)
        .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
        .where(inArray(rolePermissions.roleId, roleIds));
      if (assignedPerms.some((p) => !hasPermission(ctx.permissions, p.code))) {
        throw new ForbiddenException(
          'Cannot assign role granting permissions outside active user permissions',
        );
      }
    }

    return withTransaction(this.db, async (tx) => {
      const [updated] = await tx
        .update(users)
        .set({
          ...(input.defaultBranchId !== undefined
            ? { defaultBranchId: input.defaultBranchId }
            : {}),
          ...(input.fullNameEn !== undefined
            ? { fullNameEn: input.fullNameEn }
            : {}),
          ...(input.fullNameAr !== undefined
            ? { fullNameAr: input.fullNameAr }
            : {}),
          ...(input.preferredLocale !== undefined
            ? { preferredLocale: input.preferredLocale }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
          // (Re)activating an account is an explicit admin decision: it also clears any brute-force lock.
          ...(input.isActive === true
            ? {
                failedLoginCount: RESET_LOCKOUT_STATE.failedLoginCount,
                lockedUntil: RESET_LOCKOUT_STATE.lockedUntil,
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.id))
        .returning({
          id: users.id,
          companyId: users.companyId,
          defaultBranchId: users.defaultBranchId,
          email: users.email,
          fullNameEn: users.fullNameEn,
          fullNameAr: users.fullNameAr,
          preferredLocale: users.preferredLocale,
          isActive: users.isActive,
          updatedAt: users.updatedAt,
        });

      if (roleIds) {
        await tx
          .delete(userRoles)
          .where(
            and(
              eq(userRoles.userId, existing.id),
              eq(userRoles.companyId, ctx.companyId),
            ),
          );
        if (roleIds.length > 0) {
          await tx.insert(userRoles).values(
            roleIds.map((roleId) => ({
              userId: existing.id,
              roleId,
              companyId: ctx.companyId,
              branchId: updated?.defaultBranchId ?? existing.defaultBranchId,
            })),
          );
        }
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: updated?.defaultBranchId ?? existing.defaultBranchId,
        actorUserId: ctx.userId,
        entityType: 'user',
        entityId: existing.id,
        action: 'UPDATE',
        beforeData: {
          fullNameEn: existing.fullNameEn,
          isActive: existing.isActive,
        },
        afterData: {
          fullNameEn: updated?.fullNameEn,
          isActive: updated?.isActive,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return updated;
    });
  }

  /**
   * Admin path to clear a brute-force lock (failed_login_count / locked_until) without waiting for
   * it to expire. Same company/scope rules as {@link updateUser}; audited.
   */
  async unlockUser(ctx: RequestContextData, userId: string) {
    const [existing] = await this.db
      .select()
      .from(users)
      .where(and(eq(users.id, userId), eq(users.companyId, ctx.companyId)))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('User not found');
    }
    if (ctx.effectiveScope === 'OWN' && existing.id !== ctx.userId) {
      throw new ForbiddenException('Cannot modify another user under OWN scope');
    }
    if (ctx.effectiveScope === 'BRANCH' || ctx.effectiveScope === 'OWN') {
      assertBranchAccess(ctx, existing.defaultBranchId);
    }

    return withTransaction(this.db, async (tx) => {
      await tx
        .update(users)
        .set({
          failedLoginCount: RESET_LOCKOUT_STATE.failedLoginCount,
          lockedUntil: RESET_LOCKOUT_STATE.lockedUntil,
          updatedAt: new Date(),
        })
        .where(eq(users.id, existing.id));

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: existing.defaultBranchId,
        actorUserId: ctx.userId,
        entityType: 'user',
        entityId: existing.id,
        action: 'UNLOCK',
        beforeData: {
          failedLoginCount: existing.failedLoginCount,
          lockedUntil: existing.lockedUntil?.toISOString() ?? null,
        },
        afterData: { failedLoginCount: 0, lockedUntil: null },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return { id: existing.id, unlocked: true as const };
    });
  }

  async listRoles(ctx: RequestContextData) {
    return this.db
      .select()
      .from(roles)
      .where(eq(roles.companyId, ctx.companyId))
      .orderBy(asc(roles.code));
  }

  async createRole(ctx: RequestContextData, dto: CreateRoleDto) {
    if (DATA_SCOPE_RANK[dto.dataScope] > DATA_SCOPE_RANK[ctx.effectiveScope]) {
      throw new ForbiddenException(
        'Cannot create role with broader dataScope than active user',
      );
    }

    const [existing] = await this.db
      .select({ id: roles.id })
      .from(roles)
      .where(
        and(eq(roles.companyId, ctx.companyId), eq(roles.code, dto.code)),
      )
      .limit(1);

    if (existing) {
      throw new ConflictException(`Role '${dto.code}' already exists`);
    }

    const permissionIds = [...new Set(dto.permissionIds)];
    if (permissionIds.length > 0) {
      const foundPerms = await this.db
        .select({ id: permissions.id, code: permissions.code })
        .from(permissions)
        .where(inArray(permissions.id, permissionIds));
      if (foundPerms.length !== permissionIds.length) {
        throw new BadRequestException('One or more permissionIds do not exist');
      }
      if (foundPerms.some((p) => !hasPermission(ctx.permissions, p.code))) {
        throw new ForbiddenException(
          'Cannot grant permissions outside active user permissions',
        );
      }
    }

    return withTransaction(this.db, async (tx) => {
      const [created] = await tx
        .insert(roles)
        .values({
          companyId: ctx.companyId,
          code: dto.code,
          nameEn: dto.nameEn,
          nameAr: dto.nameAr,
          dataScope: dto.dataScope,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create role');
      }

      if (permissionIds.length > 0) {
        await tx.insert(rolePermissions).values(
          permissionIds.map((permissionId) => ({
            roleId: created.id,
            permissionId,
          })),
        );
      }

      await this.auditService.log(tx, {
        companyId: ctx.companyId,
        branchId: ctx.activeBranchId,
        actorUserId: ctx.userId,
        entityType: 'role',
        entityId: created.id,
        action: 'CREATE',
        afterData: {
          code: created.code,
          dataScope: created.dataScope,
          permissionIds,
        },
        correlationId: ctx.correlationId,
        ipAddress: ctx.ipAddress ?? null,
      });

      return created;
    });
  }

  async listPermissions() {
    return this.db
      .select()
      .from(permissions)
      .orderBy(asc(permissions.code));
  }
}
