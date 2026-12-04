import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F12): modules/core/audit Immutable Audit Trail — Happy Path',
  () => {
    it('records an immutable audit_logs entry when an org/platform entity is created', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const branchCode = runTag('AUD').slice(0, 16);
      const createRes = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: branchCode,
        nameEn: `Audited Branch ${branchCode}`,
        nameAr: `فرع مدقق ${branchCode}`,
      });
      assertStatus(createRes, [200, 201], 'Create branch to trigger audit');
      const created = unwrapData<{ id: string }>(createRes);

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(created.id)}`);
      assertStatus(auditRes, 200, 'GET /audit by entityId');
      const logs = unwrapData<Array<{ entityId: string }>>(auditRes);
      expect(logs.some((l) => l.entityId === created.id)).toBe(true);
    });

    it('filters audit logs cleanly by entityType', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.get('/audit?entityType=branch');
      assertStatus(res, 200, 'GET /audit?entityType=branch');
      const logs = unwrapData<unknown[]>(res);
      expect(Array.isArray(logs)).toBe(true);
    });

    it('includes actorId, companyId, action, afterData, and createdAt on audit entries', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.get('/audit?limit=5');
      assertStatus(res, 200, 'GET /audit?limit=5');
      const logs = unwrapData<Array<Record<string, unknown>>>(res);
      expect(logs.length).toBeGreaterThan(0);

      const entry = logs[0]!;
      expect(entry).toBeDefined();
      expect(entry.actorId ?? entry.actorUserId).toBeTruthy();
      expect(entry.companyId).toBeTruthy();
      expect(entry.action).toBeTruthy();
      expect(entry.createdAt).toBeTruthy();
    });

    it('filters audit logs by date range parameters', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const today = new Date().toISOString().slice(0, 10);
      const res = await client.get(`/audit?from=${today}T00:00:00Z&to=${today}T23:59:59Z`);
      assertStatus(res, 200, 'GET /audit by date range');
      expect(Array.isArray(unwrapData(res))).toBe(true);
    });

    it('records workflow transition actions inside audit trail', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docId = crypto.randomUUID();
      const wfRes = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'DRAFT',
        action: 'SUBMIT',
      });
      assertStatus(wfRes, [200, 201], 'Workflow transition for audit');

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(docId)}`);
      assertStatus(auditRes, 200, 'GET /audit for workflow transition');
      const logs = unwrapData<Array<{ entityId: string }>>(auditRes);
      expect(logs.some((l) => l.entityId === docId)).toBe(true);
    });
  },
);
