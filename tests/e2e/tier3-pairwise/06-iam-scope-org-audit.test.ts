import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasDatabasePackage,
  hasSharedPackage,
  loadDatabaseModule,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { readTextRel } from '../helpers/workspace-inspector.js';

interface PermissionsModule {
  DATA_SCOPES: readonly string[];
  ALL_CORE_PERMISSIONS: readonly string[];
  hasPermission: (userPermissions: readonly string[], required: string) => boolean;
  resolveEffectiveScope: (scopes: readonly string[]) => string;
}

interface SeedModule {
  seedUuid: (groupHex: string, seq: number) => string;
}

describe('Tier 3 Pairwise (06): IAM × ScopeGuard × Org Multi-Branch × Immutable Audit Trail', () => {
  describe.skipIf((!hasSharedPackage() || !hasDatabasePackage()) && !REQUIRE_M1)(
    'Deterministic RBAC Scope & Seeded Role Boundaries',
    () => {
      it('verifies DataScope rank resolution and RBAC permission boundaries across seeded ADMIN, FINANCE_MANAGER, SALES_USER, and BRANCH_CLERK roles', async () => {
        const perms = await loadSharedModule<PermissionsModule>('permissions');
        await loadDatabaseModule('seed');

        expect(perms.resolveEffectiveScope(['OWN'])).toBe('OWN');
        expect(perms.resolveEffectiveScope(['OWN', 'BRANCH'])).toBe('BRANCH');
        expect(perms.resolveEffectiveScope(['BRANCH', 'COMPANY'])).toBe('COMPANY');
        expect(perms.resolveEffectiveScope(['OWN', 'BRANCH', 'COMPANY', 'ALL'])).toBe('ALL');

        expect(perms.ALL_CORE_PERMISSIONS.length).toBeGreaterThan(20);
        expect(perms.hasPermission(['*:*:*'], 'accounting:journal:post')).toBe(true);
        expect(perms.hasPermission(['sales:*:*'], 'sales:invoice:post')).toBe(true);
        expect(perms.hasPermission(['sales:*:*'], 'accounting:journal:post')).toBe(false);
        expect(
          perms.hasPermission(
            ['sales:invoice:read', 'sales:invoice:create'],
            'sales:invoice:create',
          ),
        ).toBe(true);
        expect(
          perms.hasPermission(
            ['sales:invoice:read', 'sales:invoice:create'],
            'sales:invoice:reverse',
          ),
        ).toBe(false);

        const seedSource = readTextRel('packages/database/src/seed.ts');
        expect(seedSource).toContain('FINANCE_MANAGER');
        expect(seedSource).toContain('SALES_USER');
        expect(seedSource).toContain('BRANCH_CLERK');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live IAM ScopeGuard & Audit Attribution Integration', () => {
    it('enforces ScopeGuard & PermissionsGuard for branch-scoped jeddah@erp.local attempting RYD branch escalation or IAM role mutation', async () => {
      const adminClient = new ErpApiClient();
      assertStatus(
        await adminClient.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login to resolve RYD branch',
      );
      const branchesRes = await adminClient.get('/org/branches');
      assertStatus(branchesRes, 200, 'GET /org/branches');
      const branches = unwrapData<Array<{ id: string; code: string }>>(branchesRes);
      const rydBranch = branches.find((b) => b.code === 'RYD');
      expect(rydBranch).toBeDefined();

      const jedClient = new ErpApiClient();
      const jedLogin = await jedClient.loginCached('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      assertStatus(jedLogin, [200, 201], 'jeddah@erp.local login');

      const roleAttempt = await jedClient.post('/iam/roles', {
        code: runTag('ESC').slice(0, 20),
        nameEn: 'Escalated Role',
        nameAr: 'دور غير مصرح',
        dataScope: 'ALL',
      });
      assertErrorEnvelope(roleAttempt, [403], 'Reject jeddah@erp.local role mutation');

      const journalAttempt = await jedClient.post('/accounting/journals', {
        postingDate: '2026-11-29',
        memo: 'Unauthorized journal attempt',
        lines: [
          {
            accountId: '11111111-1111-4111-8111-111111111111',
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '100.0000',
            credit: '0.0000',
          },
          {
            accountId: '22222222-2222-4222-8222-222222222222',
            currencyCode: 'SAR',
            exchangeRate: '1.000000',
            debit: '0.0000',
            credit: '100.0000',
          },
        ],
      });
      assertErrorEnvelope(journalAttempt, [403], 'Reject jeddah@erp.local accounting journal post');

      jedClient.setScope({ branchId: rydBranch!.id });
      const crossBranchSeq = await jedClient.post('/sequences/next', {
        docType: 'SINV',
        date: '2026-11-29',
        branchId: rydBranch!.id,
      });
      assertErrorEnvelope(crossBranchSeq, [403], 'Reject RYD sequence access by JED-scoped user');

      const crossBranchRes = await jedClient.post('/sales/documents', {
        branchId: rydBranch!.id,
        docType: 'QUOTATION',
        partnerId: '11111111-1111-4111-8111-111111111111',
        docDate: '2026-11-29',
        lines: [
          {
            itemId: '22222222-2222-4222-8222-222222222222',
            uomId: '33333333-3333-4333-8333-333333333333',
            qty: '1.000000',
            unitPrice: '100.0000',
          },
        ],
      });
      assertErrorEnvelope(crossBranchRes, [403], 'Reject RYD branch escalation by JED-scoped user');
    });

    it('attributes branch/partner mutations to exact authenticated actorUserId, companyId, and afterData in immutable audit_logs', async () => {
      const seed = await loadDatabaseModule<SeedModule>('seed');
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      client.setLocale('ar');

      const meRes = await client.get('/auth/me');
      assertStatus(meRes, 200, 'GET /auth/me');
      const me = unwrapData<{ id?: string; user?: { id: string } }>(meRes);
      const actorId = me.id ?? me.user?.id;
      expect(actorId).toBeTruthy();

      const code = runTag('BA').replace(/[^A-Z0-9_]/gi, '').slice(0, 16);
      const branchRes = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code,
        nameEn: `Audited Branch ${code}`,
        nameAr: `فرع مدقق ${code}`,
      });
      assertStatus(branchRes, [200, 201], 'Create branch for audit attribution');
      const created = unwrapData<{ id: string }>(branchRes);

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(created.id)}`);
      assertStatus(auditRes, 200, 'Query audit trail for created branch');
      const logs = unwrapData<Array<Record<string, unknown>>>(auditRes);
      const entry = logs.find((l) => l.entityId === created.id);
      expect(entry).toBeDefined();
      expect(entry!.actorUserId ?? entry!.actorId).toBe(actorId);
      expect(entry!.companyId).toBe(seed.seedUuid('10000001', 1));
      expect(entry!.action).toBeTruthy();
      expect(entry!.afterData).toBeDefined();
    });
  });
});
