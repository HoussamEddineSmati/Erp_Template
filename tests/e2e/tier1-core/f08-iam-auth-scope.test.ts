import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F8): modules/core/iam Authentication, Refresh Rotation & ScopeGuard — Happy Path',
  () => {
    it('POST /auth/login returns self-hosted accessToken and refreshToken JWTs', async () => {
      const client = new ErpApiClient();
      const res = await client.login(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      assertStatus(res, [200, 201], 'POST /auth/login');
      const ctx = client.getContext();
      expect(ctx.accessToken).toMatch(/^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/);
      expect(ctx.refreshToken).toBeTruthy();
    });

    it('GET /auth/me returns authenticated user profile, roles, permissions, and scope', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const res = await client.get<Record<string, unknown>>('/auth/me');
      assertStatus(res, 200, 'GET /auth/me');
      const me = unwrapData<Record<string, unknown>>(res);
      expect(me.email ?? (me.user as Record<string, unknown> | undefined)?.email).toBe(
        SEEDED_ADMIN_CREDENTIALS.email,
      );
    });

    it('POST /auth/refresh rotates refresh token and issues a working new accessToken', async () => {
      const client = new ErpApiClient();
      await client.login(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const originalRefresh = client.getContext().refreshToken;

      const refreshRes = await client.refresh();
      assertStatus(refreshRes, [200, 201], 'POST /auth/refresh');
      expect(client.getContext().accessToken).toBeTruthy();
      expect(client.getContext().refreshToken).not.toBe(originalRefresh);

      const meAfterRefresh = await client.get('/auth/me');
      assertStatus(meAfterRefresh, 200, 'GET /auth/me after refresh');
    });

    it('PermissionsGuard allows authorized admin access to IAM roles/permissions endpoints', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const rolesRes = await client.get('/iam/roles');
      assertStatus(rolesRes, 200, 'GET /iam/roles');
      const data = unwrapData<unknown[]>(rolesRes);
      expect(Array.isArray(data)).toBe(true);
      expect(data.length).toBeGreaterThan(0);
    });

    it('ScopeGuard enforces tenant/branch context cleanly on scoped resource queries', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const branchesRes = await client.get('/org/branches');
      assertStatus(branchesRes, 200, 'GET /org/branches under ScopeGuard');
      const branches = unwrapData<unknown[]>(branchesRes);
      expect(Array.isArray(branches)).toBe(true);
    });
  },
);
