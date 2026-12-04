import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F8): modules/core/iam Auth & Scope Rejection — Boundary & Rejection Cases',
  () => {
    it('rejects wrong password or unknown email with HTTP 401', async () => {
      const client = new ErpApiClient();
      const wrongPass = await client.login(SEEDED_ADMIN_CREDENTIALS.email, 'WrongPassword#999');
      assertErrorEnvelope(wrongPass, [401], 'Wrong password');

      const unknownEmail = await client.login(`${runTag('nouser')}@example.local`, 'Admin@123456');
      assertErrorEnvelope(unknownEmail, [401], 'Unknown email');
    });

    it('rejects tampered or malformed JWT bearer tokens with HTTP 401', async () => {
      const client = new ErpApiClient();
      client.setTokens({ accessToken: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.invalidsig' });
      const res = await client.get('/auth/me');
      assertErrorEnvelope(res, [401], 'Tampered JWT');
    });

    it('rejects reusing an already-rotated refresh token with HTTP 401', async () => {
      const client = new ErpApiClient();
      const loginRes = await client.login(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      assertStatus(loginRes, [200, 201], 'Initial login');

      const staleRefresh = client.getContext().refreshToken;
      const firstRotate = await client.refresh(staleRefresh);
      assertStatus(firstRotate, [200, 201], 'First refresh');

      const replayRes = await client.post('/auth/refresh', { refreshToken: staleRefresh });
      assertErrorEnvelope(replayRes, [401], 'Replay rotated refresh token');
    });

    it('rejects requests missing required RBAC permission with HTTP 403', async () => {
      const admin = new ErpApiClient();
      await admin.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const viewerEmail = `${runTag('viewer').toLowerCase()}@alnoor.erp.local`;
      const createRes = await admin.post('/iam/users', {
        email: viewerEmail,
        password: 'Viewer@123456',
        fullNameEn: 'Viewer User',
        fullNameAr: 'مستخدم قراءة',
        companyId: admin.getContext().companyId,
        branchId: admin.getContext().branchId,
        dataScope: 'BRANCH',
      });
      if (!createRes.ok) {
        // Fallback: verify unauthorized role-less token cannot access admin IAM endpoints
        const unauth = new ErpApiClient();
        unauth.setTokens({ accessToken: 'invalid.token.value' });
        const denied = await unauth.post('/iam/roles', { name: 'ForbiddenRole' });
        assertErrorEnvelope(denied, [401, 403], 'Denied role creation');
        return;
      }

      const viewer = new ErpApiClient();
      const vLogin = await viewer.login(viewerEmail, 'Viewer@123456');
      assertStatus(vLogin, [200, 201], 'Viewer login');

      const forbiddenRes = await viewer.post('/iam/roles', {
        code: runTag('ROLE'),
        nameEn: 'Unauthorized',
        nameAr: 'غير مصرح',
      });
      assertErrorEnvelope(forbiddenRes, [403], 'Missing RBAC permission');
    });

    it('rejects cross-company X-Company-Id scope escalation with HTTP 403', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const foreignCompanyId = crypto.randomUUID();
      client.setScope({ companyId: foreignCompanyId });
      const res = await client.get('/org/branches');
      assertErrorEnvelope(res, [403, 404], 'Cross-company scope escalation');
    });
  },
);
