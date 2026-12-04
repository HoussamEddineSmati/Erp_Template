import crypto from 'node:crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import {
  getJwtAccessSecret,
  JwtAuthGuard,
} from '../common/guards/jwt-auth.guard';
import type { AuditService } from '../modules/core/audit/audit.service';
import { IamService } from '../modules/core/iam/iam.service';

function extractSqlTextAndParams(queryObj: unknown): {
  text: string;
  params: unknown[];
} {
  const params: unknown[] = [];
  const chunks: string[] = [];

  function walk(node: unknown) {
    if (node === null || node === undefined) {
      return;
    }
    if (
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      params.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        walk(item);
      }
      return;
    }
    if (typeof node === 'object') {
      const rec = node as {
        value?: unknown;
        queryChunks?: unknown[];
      };
      if (Array.isArray(rec.queryChunks)) {
        for (const c of rec.queryChunks) {
          walk(c);
        }
        return;
      }
      if (Array.isArray(rec.value)) {
        chunks.push((rec.value as string[]).join(''));
        return;
      }
    }
    params.push(node);
  }

  walk(queryObj);
  return { text: chunks.join(' '), params };
}

describe('IamService & JwtAuthGuard (F8)', () => {
  const companyA = '11111111-1111-4111-8111-111111111111';
  const companyB = '99999999-9999-4999-8999-999999999999';
  const branchRyd = '22222222-2222-4222-8222-222222222222';
  const branchJed = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';
  const roleId = '55555555-5555-4555-8555-555555555555';

  it('login verifies bcrypt password, rotates refresh tokens in transaction, and revokes family on reuse', async () => {
    const passwordHash = bcrypt.hashSync('ErpAdmin@2026', 8);
    const storedTokens: Array<{
      id: string;
      userId: string;
      tokenHash: string;
      expiresAt: Date;
      revokedAt: Date | null;
      replacedByTokenId: string | null;
    }> = [];

    const userRow = {
      id: userId,
      companyId: companyA,
      defaultBranchId: branchRyd,
      email: 'admin@erp.local',
      passwordHash,
      fullNameEn: 'System Admin',
      fullNameAr: 'مدير النظام',
      preferredLocale: 'en' as const,
      isActive: true,
    };

    const executedSqlStrings: string[] = [];
    let selectStage = 0;
    const mockDb = {
      // login reserves the attempt with one atomic UPDATE ... RETURNING (no user SELECT any more)
      update: vi.fn(() => ({
        set: vi.fn(() => ({
          where: vi.fn(() => ({
            returning: vi.fn(async () => [
              { ...userRow, failedLoginCount: 1, lockedUntil: null },
            ]),
          })),
        })),
      })),
      select: vi.fn(() => {
        const callIdx = selectStage++;
        return {
          from: vi.fn((_tbl: unknown) => {
            if (callIdx === 0) {
              // loadUserAuthz userRoles join
              return {
                innerJoin: vi.fn(() => ({
                  where: vi.fn(async () => [
                    {
                      roleId,
                      roleCode: 'ADMIN',
                      dataScope: 'ALL',
                      branchId: null,
                    },
                  ]),
                })),
              };
            }
            if (callIdx === 1) {
              // loadUserAuthz permissions join
              return {
                innerJoin: vi.fn(() => ({
                  where: vi.fn(async () => [{ code: '*:*:*' }]),
                })),
              };
            }
            return {
              where: vi.fn(() => ({
                limit: vi.fn(async () => []),
              })),
            };
          }),
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const snapshot = storedTokens.map((t) => ({ ...t }));
        let lastLockedTokenId: string | null = null;
        const tx = {
          execute: vi.fn(async (sqlQuery: unknown) => {
            const { text, params } = extractSqlTextAndParams(sqlQuery);
            executedSqlStrings.push(text);
            if (/is_active, locked_until/.test(text)) {
              // login success path: row-locked re-check of the account state
              return { rows: [{ is_active: true, locked_until: null }] };
            }
            const incomingHash = params[0] as string;
            const match = storedTokens.find((t) => t.tokenHash === incomingHash);
            if (!match) {
              return { rows: [] };
            }
            lastLockedTokenId = match.id;
            return {
              rows: [
                {
                  id: match.id,
                  user_id: match.userId,
                  token_hash: match.tokenHash,
                  expires_at: match.expiresAt,
                  revoked_at: match.revokedAt,
                  replaced_by_token_id: match.replacedByTokenId,
                },
              ],
            };
          }),
          update: vi.fn(() => ({
            set: vi.fn((vals: Record<string, unknown>) => ({
              where: vi.fn(async () => {
                if ('revokedAt' in vals && 'replacedByTokenId' in vals) {
                  const target = storedTokens.find((t) => t.id === lastLockedTokenId);
                  if (target) {
                    target.revokedAt = vals.revokedAt as Date;
                    target.replacedByTokenId = vals.replacedByTokenId as string;
                  }
                } else if ('revokedAt' in vals) {
                  for (const t of storedTokens) {
                    if (!t.revokedAt) {
                      t.revokedAt = vals.revokedAt as Date;
                    }
                  }
                }
                return [];
              }),
            })),
          })),
          insert: vi.fn(() => ({
            values: vi.fn((vals: Record<string, unknown>) => {
              const row = {
                id: `tok-${storedTokens.length + 1}`,
                userId: vals.userId as string,
                tokenHash: vals.tokenHash as string,
                expiresAt: vals.expiresAt as Date,
                revokedAt: null,
                replacedByTokenId: null,
              };
              storedTokens.push(row);
              return {
                returning: vi.fn(async () => [row]),
              };
            }),
          })),
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              where: vi.fn(() => ({
                limit: vi.fn(async () => [userRow]),
              })),
            })),
          })),
        };
        try {
          return await fn(tx);
        } catch (err) {
          // Roll back storedTokens on exception to match PostgreSQL transaction semantics
          storedTokens.splice(0, storedTokens.length, ...snapshot);
          throw err;
        }
      }),
    } as unknown as ErpDatabase;

    const jwtService = new JwtService({ secret: getJwtAccessSecret() });
    const iam = new IamService(
      mockDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );

    await expect(
      iam.login({ email: 'admin@erp.local', password: 'WrongPassword' }),
    ).rejects.toThrow(UnauthorizedException);

    selectStage = 0;
    const loginResult = await iam.login({
      email: 'admin@erp.local',
      password: 'ErpAdmin@2026',
    });
    expect(loginResult.accessToken).toBeTruthy();
    expect(loginResult.refreshToken).toBeTruthy();
    expect(storedTokens).toHaveLength(1);
    expect(storedTokens[0]!.tokenHash).toBe(
      crypto.createHash('sha256').update(loginResult.refreshToken).digest('hex'),
    );

    const rotated = await iam.refresh({
      refreshToken: loginResult.refreshToken,
    });
    expect(rotated.refreshToken).not.toBe(loginResult.refreshToken);
    expect(storedTokens).toHaveLength(2);
    expect(storedTokens[0]!.revokedAt).not.toBeNull();
    expect(storedTokens[0]!.replacedByTokenId).toBe(storedTokens[1]!.id);
    expect(executedSqlStrings[0]).toMatch(/FOR UPDATE/i);

    // Replaying the already-rotated T1 token durably revokes T2 even though refresh throws 401
    await expect(
      iam.refresh({ refreshToken: loginResult.refreshToken }),
    ).rejects.toThrow(UnauthorizedException);
    expect(storedTokens[1]!.revokedAt).not.toBeNull();

    // Subsequent refresh using T2 MUST also fail with 401 UnauthorizedException
    await expect(
      iam.refresh({ refreshToken: rotated.refreshToken }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('IamService enforces branch and dataScope isolation in createUser and updateUser', async () => {
    const branchManagerCtx: RequestContextData = {
      userId,
      email: 'mgr@erp.local',
      companyId: companyA,
      activeBranchId: branchJed,
      branchId: branchJed,
      allowedBranchIds: [branchJed],
      roleIds: [roleId],
      roles: ['SALES_USER'],
      permissions: ['iam:user:manage'],
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      locale: 'en',
      correlationId: 'corr-iam-branch',
    };

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              {
                id: 'other-user-id',
                companyId: companyA,
                defaultBranchId: branchRyd,
                fullNameEn: 'Riyadh User',
                isActive: true,
              },
            ]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const jwtService = new JwtService({ secret: getJwtAccessSecret() });
    const iam = new IamService(
      mockDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );

    await expect(
      iam.createUser(branchManagerCtx, {
        email: 'new@erp.local',
        password: 'Password@123',
        fullNameEn: 'New User',
        fullNameAr: 'مستخدم جديد',
        defaultBranchId: branchRyd,
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      iam.createUser(branchManagerCtx, {
        email: 'new2@erp.local',
        password: 'Password@123',
        fullNameEn: 'New User 2',
        fullNameAr: 'مستخدم جديد 2',
        defaultBranchId: branchJed,
        dataScope: 'COMPANY',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      iam.updateUser(branchManagerCtx, 'other-user-id', {
        fullNameEn: 'Tampered',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('JwtAuthGuard rejects mismatched X-Company-Id and unassigned X-Branch-Id with 403', async () => {
    const jwtService = new JwtService({ secret: getJwtAccessSecret() });
    const token = await jwtService.signAsync({
      sub: userId,
      companyId: companyA,
      email: 'jeddah@erp.local',
    });

    const makeMockDb = (branchFound: boolean) => {
      let step = 0;
      return {
        select: vi.fn(() => {
          const cur = step++;
          return {
            from: vi.fn(() => {
              if (cur === 0) {
                return {
                  where: vi.fn(() => ({
                    limit: vi.fn(async () => [
                      {
                        id: userId,
                        companyId: companyA,
                        defaultBranchId: branchJed,
                        email: 'jeddah@erp.local',
                        preferredLocale: 'en',
                        isActive: true,
                      },
                    ]),
                  })),
                };
              }
              if (cur === 1) {
                return {
                  innerJoin: vi.fn(() => ({
                    where: vi.fn(async () => [
                      {
                        roleId,
                        roleCode: 'SALES_USER',
                        dataScope: 'BRANCH',
                        branchId: branchJed,
                      },
                    ]),
                  })),
                };
              }
              if (cur === 2) {
                return {
                  innerJoin: vi.fn(() => ({
                    where: vi.fn(async () => [{ code: 'sales:invoice:read' }]),
                  })),
                };
              }
              return {
                where: vi.fn(() => ({
                  limit: vi.fn(async () =>
                    branchFound ? [{ id: branchRyd }] : [],
                  ),
                })),
              };
            }),
          };
        }),
      } as unknown as ErpDatabase;
    };

    const makeExecCtx = (headers: Record<string, string>) =>
      ({
        getHandler: () => ({}),
        getClass: () => ({}),
        switchToHttp: () => ({
          getRequest: () => ({
            headers: {
              authorization: `Bearer ${token}`,
              ...headers,
            },
            ip: '127.0.0.1',
          }),
        }),
      }) as unknown as Parameters<JwtAuthGuard['canActivate']>[0];

    const reflector = new Reflector();
    const guardCrossCompany = new JwtAuthGuard(
      reflector,
      jwtService,
      makeMockDb(true),
    );
    await expect(
      guardCrossCompany.canActivate(
        makeExecCtx({ 'x-company-id': companyB }),
      ),
    ).rejects.toThrow(ForbiddenException);

    const guardCrossBranch = new JwtAuthGuard(
      reflector,
      jwtService,
      makeMockDb(true),
    );
    await expect(
      guardCrossBranch.canActivate(
        makeExecCtx({ 'x-branch-id': branchRyd }),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('prevents scope & permission escalation in createRole, createUser, and updateUser while allowing ADMIN createRole', async () => {
    const permRoleManageId = '66666666-6666-4666-8666-666666666666';
    const permJournalPostId = '77777777-7777-4777-8777-777777777777';
    const permWildcardId = '88888888-8888-4888-8888-888888888888';
    const sameScopeRoleId = 'aaaa1111-1111-4111-8111-111111111111';

    const branchRoleMgrCtx: RequestContextData = {
      userId,
      email: 'rolemgr@erp.local',
      companyId: companyA,
      activeBranchId: branchJed,
      branchId: branchJed,
      allowedBranchIds: [branchJed],
      roleIds: [roleId],
      roles: ['BRANCH_ROLE_MGR'],
      permissions: ['iam:role:manage', 'iam:user:manage'],
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      locale: 'en',
      correlationId: 'corr-iam-esc',
    };

    const adminCtx: RequestContextData = {
      ...branchRoleMgrCtx,
      email: 'admin@erp.local',
      allowedBranchIds: null,
      roles: ['ADMIN'],
      permissions: ['*:*:*'],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
    };

    const jwtService = new JwtService({ secret: getJwtAccessSecret() });

    // 1. createRole scope escalation (BRANCH caller -> ALL or COMPANY role)
    const scopeMockDb = {
      select: vi.fn(),
    } as unknown as ErpDatabase;
    const iamScope = new IamService(
      scopeMockDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await expect(
      iamScope.createRole(branchRoleMgrCtx, {
        code: 'SUPER_ROLE',
        nameEn: 'Super Role',
        nameAr: 'دور فائق',
        dataScope: 'ALL',
        permissionIds: [],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      iamScope.createRole(branchRoleMgrCtx, {
        code: 'COMP_ROLE',
        nameEn: 'Company Role',
        nameAr: 'دور شركة',
        dataScope: 'COMPANY',
        permissionIds: [],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. createRole permission escalation (BRANCH caller -> *:*:* or accounting:journal:post)
    const makeCreateRoleDb = (permsToReturn: Array<{ id: string; code: string }>) => {
      let selectIdx = 0;
      return {
        select: vi.fn(() => {
          const cur = selectIdx++;
          return {
            from: vi.fn(() => ({
              where: vi.fn(() => {
                if (cur === 0) {
                  // duplicate role code check
                  return { limit: vi.fn(async () => []) };
                }
                // permissions lookup
                return Promise.resolve(permsToReturn);
              }),
            })),
          };
        }),
        transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
          const tx = {
            insert: vi.fn(() => ({
              values: vi.fn((vals: Record<string, unknown>) => ({
                returning: vi.fn(async () => [{ id: 'new-role-id', ...vals }]),
              })),
            })),
          };
          return fn(tx);
        }),
      } as unknown as ErpDatabase;
    };

    const iamPermWildcard = new IamService(
      makeCreateRoleDb([{ id: permWildcardId, code: '*:*:*' }]),
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await expect(
      iamPermWildcard.createRole(branchRoleMgrCtx, {
        code: 'ESC_WILDCARD',
        nameEn: 'Esc Wildcard',
        nameAr: 'تصعيد',
        dataScope: 'BRANCH',
        permissionIds: [permWildcardId],
      }),
    ).rejects.toThrow(ForbiddenException);

    const iamPermPost = new IamService(
      makeCreateRoleDb([{ id: permJournalPostId, code: 'accounting:journal:post' }]),
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await expect(
      iamPermPost.createRole(branchRoleMgrCtx, {
        code: 'ESC_POST',
        nameEn: 'Esc Post',
        nameAr: 'تصعيد ترحيل',
        dataScope: 'BRANCH',
        permissionIds: [permJournalPostId],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. ADMIN (*:*:* / ALL) createRole succeeds
    const iamAdmin = new IamService(
      makeCreateRoleDb([
        { id: permRoleManageId, code: 'iam:role:manage' },
        { id: permJournalPostId, code: 'accounting:journal:post' },
      ]),
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    const createdRole = await iamAdmin.createRole(adminCtx, {
      code: 'FIN_ROLE',
      nameEn: 'Finance Role',
      nameAr: 'دور مالي',
      dataScope: 'ALL',
      permissionIds: [permRoleManageId, permJournalPostId],
    });
    expect(createdRole.code).toBe('FIN_ROLE');

    // 4. createUser role-permission escalation (403)
    let createUserSelect = 0;
    const createUserDb = {
      select: vi.fn(() => {
        const cur = createUserSelect++;
        return {
          from: vi.fn(() => {
            if (cur === 0) {
              // existing user by email
              return { where: vi.fn(() => ({ limit: vi.fn(async () => []) })) };
            }
            if (cur === 1) {
              // branch validation
              return {
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [{ id: branchJed }]),
                })),
              };
            }
            if (cur === 2) {
              // roles lookup (same BRANCH scope!)
              return {
                where: vi.fn(async () => [
                  { id: sameScopeRoleId, dataScope: 'BRANCH' },
                ]),
              };
            }
            // rolePermissions innerJoin permissions
            return {
              innerJoin: vi.fn(() => ({
                where: vi.fn(async () => [{ code: 'accounting:journal:post' }]),
              })),
            };
          }),
        };
      }),
    } as unknown as ErpDatabase;

    const iamCreateUserEsc = new IamService(
      createUserDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await expect(
      iamCreateUserEsc.createUser(branchRoleMgrCtx, {
        email: 'escalated@erp.local',
        password: 'Password@123',
        fullNameEn: 'Escalated',
        fullNameAr: 'مصعد',
        defaultBranchId: branchJed,
        roleIds: [sameScopeRoleId],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 5. updateUser role-permission escalation (including OWN self-update -> 403)
    let updateUserSelect = 0;
    const ownCtx: RequestContextData = {
      ...branchRoleMgrCtx,
      effectiveScope: 'OWN',
      dataScope: 'OWN',
    };
    const updateUserDb = {
      select: vi.fn(() => {
        const cur = updateUserSelect++;
        return {
          from: vi.fn(() => {
            if (cur === 0) {
              // existing user lookup
              return {
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [
                    {
                      id: userId,
                      companyId: companyA,
                      defaultBranchId: branchJed,
                      fullNameEn: 'Self',
                      isActive: true,
                    },
                  ]),
                })),
              };
            }
            if (cur === 1) {
              // roles lookup (same OWN scope!)
              return {
                where: vi.fn(async () => [
                  { id: sameScopeRoleId, dataScope: 'OWN' },
                ]),
              };
            }
            // rolePermissions innerJoin permissions
            return {
              innerJoin: vi.fn(() => ({
                where: vi.fn(async () => [{ code: '*:*:*' }]),
              })),
            };
          }),
        };
      }),
    } as unknown as ErpDatabase;

    const iamUpdateUserEsc = new IamService(
      updateUserDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await expect(
      iamUpdateUserEsc.updateUser(ownCtx, userId, {
        roleIds: [sameScopeRoleId],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('IamService.listUsers restricts BRANCH scope with allowedBranchIds: null to activeBranchId and deduplicates duplicate permissionIds/roleIds', async () => {
    const jwtService = new JwtService({ secret: getJwtAccessSecret() });

    const allUsersInCompany = [
      {
        id: 'u-jed',
        companyId: companyA,
        defaultBranchId: branchJed,
        email: 'jed@erp.local',
      },
      {
        id: 'u-ryd',
        companyId: companyA,
        defaultBranchId: branchRyd,
        email: 'ryd@erp.local',
      },
      {
        id: 'u-null',
        companyId: companyA,
        defaultBranchId: null,
        email: 'hq@erp.local',
      },
    ];

    const listDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(async () => allUsersInCompany),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const iamList = new IamService(
      listDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );

    const branchNullAllowedCtx: RequestContextData = {
      userId,
      email: 'mgr@erp.local',
      companyId: companyA,
      activeBranchId: branchJed,
      branchId: branchJed,
      allowedBranchIds: null,
      roleIds: [roleId],
      roles: ['BRANCH_MGR'],
      permissions: ['iam:user:read'],
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      locale: 'en',
      correlationId: 'corr-iam-list-branch',
    };

    const restricted = await iamList.listUsers(branchNullAllowedCtx);
    expect(restricted).toHaveLength(1);
    expect(restricted[0]!.id).toBe('u-jed');

    const branchNoActiveCtx: RequestContextData = {
      ...branchNullAllowedCtx,
      activeBranchId: null,
      branchId: null,
    };
    expect(await iamList.listUsers(branchNoActiveCtx)).toEqual([]);

    // Deduplicate permissionIds in createRole and roleIds in createUser/updateUser
    const permId = '66666666-6666-4666-8666-666666666666';
    const insertedRolePermBatches: unknown[][] = [];
    const insertedUserRoleBatches: unknown[][] = [];

    let roleCreateSelect = 0;
    const dedupRoleDb = {
      select: vi.fn(() => {
        const cur = roleCreateSelect++;
        return {
          from: vi.fn(() => ({
            where: vi.fn(() => {
              if (cur === 0) {
                return { limit: vi.fn(async () => []) };
              }
              return Promise.resolve([{ id: permId, code: 'iam:role:read' }]);
            }),
          })),
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        let insertIdx = 0;
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: unknown) => {
              if (insertIdx++ === 0) {
                return {
                  returning: vi.fn(async () => [
                    { id: 'role-dedup', ...(vals as Record<string, unknown>) },
                  ]),
                };
              }
              insertedRolePermBatches.push(vals as unknown[]);
              return Promise.resolve([]);
            }),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const iamDedup = new IamService(
      dedupRoleDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await iamDedup.createRole(
      {
        ...branchNullAllowedCtx,
        effectiveScope: 'ALL',
        dataScope: 'ALL',
        permissions: ['*:*:*'],
      },
      {
        code: 'DEDUP_ROLE',
        nameEn: 'Dedup Role',
        nameAr: 'دور مكرر',
        dataScope: 'BRANCH',
        permissionIds: [permId, permId],
      },
    );
    expect(insertedRolePermBatches).toHaveLength(1);
    expect(insertedRolePermBatches[0]).toHaveLength(1);

    let userCreateSelect = 0;
    const dedupUserDb = {
      select: vi.fn(() => {
        const cur = userCreateSelect++;
        return {
          from: vi.fn(() => {
            if (cur === 0) {
              return { where: vi.fn(() => ({ limit: vi.fn(async () => []) })) };
            }
            if (cur === 1) {
              return {
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [{ id: branchJed }]),
                })),
              };
            }
            if (cur === 2) {
              return {
                where: vi.fn(async () => [{ id: roleId, dataScope: 'BRANCH' }]),
              };
            }
            return {
              innerJoin: vi.fn(() => ({
                where: vi.fn(async () => [{ code: 'iam:user:read' }]),
              })),
            };
          }),
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        let insertIdx = 0;
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: unknown) => {
              if (insertIdx++ === 0) {
                return {
                  returning: vi.fn(async () => [
                    { id: 'user-dedup', ...(vals as Record<string, unknown>) },
                  ]),
                };
              }
              insertedUserRoleBatches.push(vals as unknown[]);
              return Promise.resolve([]);
            }),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const iamDedupUser = new IamService(
      dedupUserDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await iamDedupUser.createUser(
      {
        ...branchNullAllowedCtx,
        effectiveScope: 'ALL',
        dataScope: 'ALL',
        permissions: ['*:*:*'],
      },
      {
        email: 'dedup@erp.local',
        password: 'Password@123',
        fullNameEn: 'Dedup User',
        fullNameAr: 'مستخدم مكرر',
        defaultBranchId: branchJed,
        roleIds: [roleId, roleId],
      },
    );
    expect(insertedUserRoleBatches).toHaveLength(1);
    expect(insertedUserRoleBatches[0]).toHaveLength(1);

    let userUpdateSelect = 0;
    const updatedUserRoleBatches: unknown[][] = [];
    const dedupUpdateUserDb = {
      select: vi.fn(() => {
        const cur = userUpdateSelect++;
        return {
          from: vi.fn(() => {
            if (cur === 0) {
              return {
                where: vi.fn(() => ({
                  limit: vi.fn(async () => [
                    {
                      id: 'user-dedup',
                      companyId: companyA,
                      defaultBranchId: branchJed,
                      fullNameEn: 'Dedup User',
                      isActive: true,
                    },
                  ]),
                })),
              };
            }
            if (cur === 1) {
              return {
                where: vi.fn(async () => [{ id: roleId, dataScope: 'BRANCH' }]),
              };
            }
            return {
              innerJoin: vi.fn(() => ({
                where: vi.fn(async () => [{ code: 'iam:user:read' }]),
              })),
            };
          }),
        };
      }),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          update: vi.fn(() => ({
            set: vi.fn(() => ({
              where: vi.fn(() => ({
                returning: vi.fn(async () => [
                  {
                    id: 'user-dedup',
                    companyId: companyA,
                    defaultBranchId: branchJed,
                    email: 'dedup@erp.local',
                    fullNameEn: 'Dedup User',
                    fullNameAr: 'مستخدم مكرر',
                    preferredLocale: 'en',
                    isActive: true,
                    updatedAt: new Date(),
                  },
                ]),
              })),
            })),
          })),
          delete: vi.fn(() => ({
            where: vi.fn(async () => []),
          })),
          insert: vi.fn(() => ({
            values: vi.fn((vals: unknown) => {
              updatedUserRoleBatches.push(vals as unknown[]);
              return Promise.resolve([]);
            }),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const iamDedupUpdateUser = new IamService(
      dedupUpdateUserDb,
      jwtService,
      { log: vi.fn() } as unknown as AuditService,
    );
    await iamDedupUpdateUser.updateUser(
      {
        ...branchNullAllowedCtx,
        effectiveScope: 'ALL',
        dataScope: 'ALL',
        permissions: ['*:*:*'],
      },
      'user-dedup',
      {
        roleIds: [roleId, roleId],
      },
    );
    expect(updatedUserRoleBatches).toHaveLength(1);
    expect(updatedUserRoleBatches[0]).toHaveLength(1);
  });
});
