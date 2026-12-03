import {
  type ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import {
  REQUIRED_ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
  RequireAnyPermission,
} from '../common/decorators/require-permissions.decorator';
import { PermissionsGuard } from '../common/guards/permissions.guard';
import {
  assertBranchAccess,
  assertCompanyAccess,
  assertRecordScope,
  ScopeGuard,
} from '../common/guards/scope.guard';

function makeContext(
  erpContext: RequestContextData | undefined,
  headers: Record<string, string> = {},
): ExecutionContext {
  const req = {
    erpContext,
    headers,
  };
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => req,
    }),
  } as unknown as ExecutionContext;
}

describe('ScopeGuard & PermissionsGuard (F8)', () => {
  const companyA = '11111111-1111-4111-8111-111111111111';
  const companyB = '99999999-9999-4999-8999-999999999999';
  const branchRyd = '22222222-2222-4222-8222-222222222222';
  const branchJed = '33333333-3333-4333-8333-333333333333';
  const user1 = '44444444-4444-4444-8444-444444444444';
  const user2 = '55555555-5555-4555-8555-555555555555';

  function baseCtx(
    overrides: Partial<RequestContextData> = {},
  ): RequestContextData {
    return {
      userId: user1,
      email: 'user@erp.local',
      companyId: companyA,
      activeBranchId: branchRyd,
      branchId: branchRyd,
      allowedBranchIds: null,
      roleIds: [],
      roles: [],
      permissions: [],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
      locale: 'en',
      correlationId: 'corr-1',
      ...overrides,
    };
  }

  it('rejects unauthenticated requests missing erpContext', () => {
    const reflector = new Reflector();
    const guard = new ScopeGuard(reflector);
    expect(() => guard.canActivate(makeContext(undefined))).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects cross-company X-Company-Id header mismatch with 403 Forbidden', () => {
    const reflector = new Reflector();
    const guard = new ScopeGuard(reflector);
    const ctx = baseCtx({ effectiveScope: 'ALL' });

    expect(() =>
      guard.canActivate(makeContext(ctx, { 'x-company-id': companyB })),
    ).toThrow(ForbiddenException);
  });

  it('rejects branch outside allowedBranchIds for BRANCH and OWN scopes', () => {
    const reflector = new Reflector();
    const guard = new ScopeGuard(reflector);
    const branchCtx = baseCtx({
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      activeBranchId: branchRyd,
      allowedBranchIds: [branchJed],
    });

    expect(() => guard.canActivate(makeContext(branchCtx))).toThrow(
      ForbiddenException,
    );
  });

  it('enforces ALL, COMPANY, BRANCH, and OWN record scope invariants', () => {
    const allCtx = baseCtx({ effectiveScope: 'ALL' });
    expect(() =>
      assertRecordScope(allCtx, {
        companyId: companyA,
        branchId: branchJed,
        createdByUserId: user2,
      }),
    ).not.toThrow();
    expect(() => assertCompanyAccess(allCtx, companyB)).toThrow(
      ForbiddenException,
    );

    const companyCtx = baseCtx({ effectiveScope: 'COMPANY' });
    expect(() =>
      assertRecordScope(companyCtx, {
        companyId: companyA,
        branchId: branchJed,
        createdByUserId: user2,
      }),
    ).not.toThrow();

    const branchCtx = baseCtx({
      effectiveScope: 'BRANCH',
      activeBranchId: branchJed,
      allowedBranchIds: [branchJed],
    });
    expect(() =>
      assertRecordScope(branchCtx, {
        companyId: companyA,
        branchId: branchJed,
        createdByUserId: user2,
      }),
    ).not.toThrow();
    expect(() => assertBranchAccess(branchCtx, branchRyd)).toThrow(
      ForbiddenException,
    );

    const ownCtx = baseCtx({
      effectiveScope: 'OWN',
      activeBranchId: branchJed,
      allowedBranchIds: [branchJed],
    });
    expect(() =>
      assertRecordScope(ownCtx, {
        companyId: companyA,
        branchId: branchJed,
        createdByUserId: user1,
      }),
    ).not.toThrow();
    expect(() =>
      assertRecordScope(ownCtx, {
        companyId: companyA,
        branchId: branchJed,
        createdByUserId: user2,
      }),
    ).toThrow(ForbiddenException);
  });

  it('PermissionsGuard validates exact, wildcard, and missing permissions', () => {
    const reflector = {
      getAllAndOverride: (key: string) => {
        if (key === 'erp:isPublic') return false;
        if (key === 'erp:requiredPermissions') return ['org:branch:manage'];
        return undefined;
      },
    } as unknown as Reflector;
    const guard = new PermissionsGuard(reflector);

    expect(
      guard.canActivate(makeContext(baseCtx({ permissions: ['*:*:*'] }))),
    ).toBe(true);
    expect(
      guard.canActivate(
        makeContext(baseCtx({ permissions: ['org:branch:manage'] })),
      ),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        makeContext(baseCtx({ permissions: ['org:branch:read'] })),
      ),
    ).toThrow(ForbiddenException);
  });

  it('PermissionsGuard supports @RequireAnyPermission with OR semantics and preserves missing erpContext 401', () => {
    class SampleController {
      @RequireAnyPermission(
        'sales:quotation:read',
        'sales:order:read',
        'sales:invoice:read',
      )
      listDocuments() {}
    }

    const handler = SampleController.prototype.listDocuments;
    const anyMetadata = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      handler,
    );
    expect(anyMetadata).toEqual([
      'sales:quotation:read',
      'sales:order:read',
      'sales:invoice:read',
    ]);

    const reflector = {
      getAllAndOverride: (key: string) => {
        if (key === 'erp:isPublic') return false;
        if (key === REQUIRED_PERMISSIONS_KEY) return undefined;
        if (key === REQUIRED_ANY_PERMISSIONS_KEY) return anyMetadata;
        return undefined;
      },
    } as unknown as Reflector;
    const guard = new PermissionsGuard(reflector);

    expect(() => guard.canActivate(makeContext(undefined))).toThrow(
      UnauthorizedException,
    );

    expect(
      guard.canActivate(
        makeContext(baseCtx({ permissions: ['sales:invoice:read'] })),
      ),
    ).toBe(true);
    expect(
      guard.canActivate(makeContext(baseCtx({ permissions: ['sales:*:*'] }))),
    ).toBe(true);
    expect(
      guard.canActivate(makeContext(baseCtx({ permissions: ['*:*:*'] }))),
    ).toBe(true);
    expect(() =>
      guard.canActivate(
        makeContext(baseCtx({ permissions: ['purchasing:bill:read'] })),
      ),
    ).toThrow(ForbiddenException);
  });
});
