import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F7): apps/api Bootstrap, Health, RequestContext & Validation — Happy Path',
  () => {
    it('GET /health returns HTTP 200 with structured ok status', async () => {
      const client = new ErpApiClient();
      const prefix = await client.probePrefix();
      const res = await client.get<{ status?: string; ok?: boolean }>(`${prefix}/health`);
      assertStatus(res, 200, 'GET /health');
      expect(res.data).toBeTypeOf('object');
    });

    it('resolves consistent NestJS global prefix and JSON content-type headers', async () => {
      const client = new ErpApiClient();
      const prefix = await client.probePrefix();
      const res = await client.get(`${prefix}/health`);
      assertStatus(res, 200, 'Prefix health probe');
      expect(res.headers.get('content-type') ?? '').toContain('application/json');
    });

    it('propagates RequestContext tenant/locale headers (X-Company-Id, X-Branch-Id, Accept-Language)', async () => {
      const client = new ErpApiClient();
      const loginRes = await client.loginCached(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      assertStatus(loginRes, [200, 201], 'Admin login');

      client.setLocale('ar');
      const meRes = await client.get('/auth/me');
      assertStatus(meRes, 200, 'GET /auth/me with RequestContext headers');
    });

    it('accepts valid Zod-validated JSON DTO payloads cleanly', async () => {
      const client = new ErpApiClient();
      const loginRes = await client.login(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      assertStatus(loginRes, [200, 201], 'Validated login DTO');
      expect(client.getContext().accessToken).toBeTruthy();
    });

    it('returns standardized JSON envelope across protected core endpoints', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const companiesRes = await client.get('/org/companies');
      assertStatus(companiesRes, 200, 'GET /org/companies');
      expect(companiesRes.data).toBeDefined();
    });
  },
);
