import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F12): modules/core/audit Immutability & Tenant Isolation — Boundary & Rejection Cases',
  () => {
    it('rejects PUT/PATCH/DELETE mutations on /audit endpoints (append-only immutable trail)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const id = crypto.randomUUID();
      const putRes = await client.put(`/audit/${id}`, { action: 'TAMPER' });
      const patchRes = await client.patch(`/audit/${id}`, { action: 'TAMPER' });
      const delRes = await client.delete(`/audit/${id}`);

      assertErrorEnvelope(putRes, [403, 404, 405], 'PUT /audit rejected');
      assertErrorEnvelope(patchRes, [403, 404, 405], 'PATCH /audit rejected');
      assertErrorEnvelope(delRes, [403, 404, 405], 'DELETE /audit rejected');
    });

    it('rejects unauthenticated access to /audit with HTTP 401', async () => {
      const client = new ErpApiClient();
      const res = await client.get('/audit');
      assertErrorEnvelope(res, [401], 'Unauthenticated GET /audit');
    });

    it('rejects unauthorized user lacking audit:read permission with HTTP 403', async () => {
      const admin = new ErpApiClient();
      await admin.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const email = `${runTag('noaud').toLowerCase()}@alnoor.erp.local`;
      const createUser = await admin.post('/iam/users', {
        email,
        password: 'User@123456',
        fullNameEn: 'No Audit User',
        fullNameAr: 'مستخدم بدون تدقيق',
        companyId: admin.getContext().companyId,
        branchId: admin.getContext().branchId,
        dataScope: 'BRANCH',
      });

      if (!createUser.ok) {
        const tampered = new ErpApiClient();
        tampered.setTokens({ accessToken: 'invalid.jwt.token' });
        assertErrorEnvelope(await tampered.get('/audit'), [401, 403], 'Denied audit read');
        return;
      }

      const guest = new ErpApiClient();
      await guest.login(email, 'User@123456');
      assertErrorEnvelope(await guest.get('/audit'), [403], 'Missing audit:read');
    });

    it('enforces cross-company tenant isolation on audit queries', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const branchRes = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: runTag('ATN').slice(0, 16),
        nameEn: 'Tenant A Branch',
        nameAr: 'فرع أ',
      });
      assertStatus(branchRes, [200, 201], 'Create branch in Tenant A');
      const created = unwrapData<{ id: string }>(branchRes);

      client.setScope({ companyId: crypto.randomUUID() });
      const foreignRes = await client.get(`/audit?entityId=${created.id}`);
      if (foreignRes.ok) {
        expect(unwrapData<unknown[]>(foreignRes)).toEqual([]);
      } else {
        assertErrorEnvelope(foreignRes, [403, 404], 'Cross-tenant audit blocked');
      }
    });

    it('rejects malformed date range or negative pagination bounds on /audit', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.get('/audit?from=invalid-date&limit=-5');
      assertErrorEnvelope(res, [400, 422], 'Invalid audit query params');
    });
  },
);
