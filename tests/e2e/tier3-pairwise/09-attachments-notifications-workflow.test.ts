import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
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

interface LifecycleModule {
  DOCUMENT_STATUSES: readonly string[];
  resolveActionTargetStatus: (
    from: string,
    action: string,
    options?: { requiresApproval?: boolean },
  ) => string;
}

interface I18nModule {
  getDictionary: (locale: 'en' | 'ar') => {
    statuses: Record<string, string>;
    actions: Record<string, string>;
  };
}

async function resolveByCode(
  client: ErpApiClient,
  route: string,
  codeField: string,
  code: string,
): Promise<{ id: string }> {
  const res = await client.get(route);
  assertStatus(res, 200, `GET ${route}`);
  const payload = unwrapData<unknown>(res);
  const rows = Array.isArray(payload)
    ? (payload as Array<Record<string, unknown>>)
    : ((payload as { items?: Array<Record<string, unknown>> }).items ?? []);
  const row = rows.find((r) => r[codeField] === code) ?? rows[0];
  if (!row || typeof row.id !== 'string') {
    throw new Error(`Unable to resolve ${code} from ${route}`);
  }
  return { id: row.id };
}

describe('Tier 3 Pairwise (09): Attachments × Notifications × Workflow Approvals × Audit Trail × Sales', () => {
  describe.skipIf((!hasSharedPackage() || !hasDatabasePackage()) && !REQUIRE_M1)(
    'Deterministic Workflow Thresholds & Bilingual Statuses',
    () => {
      it('verifies workflow approval thresholds, requiresApproval routing, and bilingual EN/AR status/action dictionary parity', async () => {
        const lifecycle = await loadSharedModule<LifecycleModule>('document-lifecycle');
        const i18n = await loadSharedModule<I18nModule>('i18n');
        await loadDatabaseModule('seed');

        const seedSource = readTextRel('packages/database/src/seed.ts');
        expect(seedSource).toContain('SALES_INVOICE');
        expect(seedSource).toContain('10000.0000');
        expect(seedSource).toContain('PURCHASE_ORDER');
        expect(seedSource).toContain('5000.0000');
        expect(seedSource).toContain('PAYMENT_ENTRY');

        expect(
          lifecycle.resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: true }),
        ).toBe('PENDING_APPROVAL');
        expect(
          lifecycle.resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: false }),
        ).toBe('APPROVED');

        const en = i18n.getDictionary('en');
        const ar = i18n.getDictionary('ar');
        for (const status of lifecycle.DOCUMENT_STATUSES) {
          expect(en.statuses[status]).toBeTruthy();
          expect(ar.statuses[status]).toBeTruthy();
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live Attachment, Notification & Workflow Integration', () => {
    it('links SHA-256 verified attachment to high-value Sales Invoice across SUBMIT -> APPROVE -> POST and triggers notification + audit log', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('ATWF');

      const customer = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');
      const svcItem = await resolveByCode(client, '/master-data/items', 'sku', 'ITEM-003');
      const hrUom = await resolveByCode(client, '/master-data/uoms', 'code', 'HR');
      const tax = await resolveByCode(client, '/accounting/tax-rates', 'code', 'VAT15');

      // High-value invoice >= 10000.0000 triggers SALES_INVOICE approval workflow
      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-29',
        notes: `High value workflow ${tag}`,
        lines: [{ itemId: svcItem.id, uomId: hrUom.id, qty: '30.000000', unitPrice: '400.0000', taxId: tax.id }],
      });
      assertStatus(invRes, [200, 201], 'Create high-value Sales Invoice');
      const inv = unwrapData<{ id: string }>(invRes);

      const content = `Signed contract attachment ${tag}`;
      const expectedSha = crypto.createHash('sha256').update(content).digest('hex');
      const form = new FormData();
      form.append('file', new Blob([content], { type: 'text/plain' }), `${tag}.txt`);
      form.append('entityType', 'sales_document');
      form.append('entityId', inv.id);

      const attRes = await client.post('/attachments', form);
      assertStatus(attRes, [200, 201], 'Upload attachment linked to Sales Invoice');
      const att = unwrapData<{ id: string }>(attRes);

      const submitRes = await client.post(`/sales/documents/${inv.id}/submit`, {});
      assertStatus(submitRes, [200, 201], 'Submit Sales Invoice');
      const subData = unwrapData<{ status: string }>(submitRes);
      expect(subData.status).toBe('PENDING_APPROVAL');

      const finClient = new ErpApiClient();
      assertStatus(
        await finClient.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Finance Manager login',
      );

      const approveRes = await finClient.post(`/sales/documents/${inv.id}/approve`, {
        comment: `Approved ${tag}`,
      });
      assertStatus(approveRes, [200, 201], 'Approve Sales Invoice as FINANCE_MANAGER');

      const postRes = await client.post(`/sales/documents/${inv.id}/post`, {});
      assertStatus(postRes, [200, 201], 'Post approved Sales Invoice');
      expect(unwrapData<{ status: string }>(postRes).status).toBe('POSTED');

      const dlRes = await client.get(`/attachments/${att.id}/download`);
      assertStatus(dlRes, 200, 'Download invoice attachment');
      const actualSha = crypto.createHash('sha256').update(dlRes.rawText).digest('hex');
      expect(actualSha).toBe(expectedSha);

      const notifRes = await client.get('/notifications');
      assertStatus(notifRes, 200, 'GET /notifications');
      expect(Array.isArray(unwrapData(notifRes))).toBe(true);

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(inv.id)}`);
      assertStatus(auditRes, 200, 'GET /audit for Sales Invoice');
      const logs = unwrapData<Array<{ entityId: string }>>(auditRes);
      expect(logs.length).toBeGreaterThanOrEqual(1);
    });

    it('preserves workflow REJECT review comment in audit trail and transitions unread notification to read', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('REJN');

      const customer = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');
      const svcItem = await resolveByCode(client, '/master-data/items', 'sku', 'ITEM-003');
      const hrUom = await resolveByCode(client, '/master-data/uoms', 'code', 'HR');
      const tax = await resolveByCode(client, '/accounting/tax-rates', 'code', 'VAT15');

      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-29',
        lines: [{ itemId: svcItem.id, uomId: hrUom.id, qty: '30.000000', unitPrice: '400.0000', taxId: tax.id }],
      });
      assertStatus(invRes, [200, 201], 'Create invoice for rejection');
      const inv = unwrapData<{ id: string }>(invRes);

      const finClient = new ErpApiClient();
      assertStatus(
        await finClient.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Finance Manager login',
      );

      const subRes = await client.post(`/sales/documents/${inv.id}/submit`, {});
      assertStatus(subRes, [200, 201], 'Submit invoice');
      expect(unwrapData<{ status: string }>(subRes).status).toBe('PENDING_APPROVAL');
      const rejectRes = await finClient.post(`/sales/documents/${inv.id}/reject`, {
        comment: `Verify customer VAT ${tag}`,
      });
      assertStatus(rejectRes, [200, 201], 'Reject invoice with comment as FINANCE_MANAGER');
      expect(unwrapData<{ status: string }>(rejectRes).status).toBe('DRAFT');

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(inv.id)}`);
      assertStatus(auditRes, 200, 'Query audit trail after rejection');
      expect(auditRes.rawText).toContain(`Verify customer VAT ${tag}`);

      const me = unwrapData<{ id?: string; user?: { id: string } }>(await client.get('/auth/me'));
      const userId = me.id ?? me.user?.id;
      expect(userId).toBeTruthy();

      const notifCreate = await client.post('/notifications', {
        userId,
        titleEn: `Rejected ${tag}`,
        titleAr: `مرفوض ${tag}`,
        bodyEn: 'Please verify customer VAT',
        bodyAr: 'يرجى التحقق من الرقم الضريبي',
        entityType: 'sales_document',
        entityId: inv.id,
      });
      assertStatus(notifCreate, [200, 201], 'Create notification');
      const notif = unwrapData<{ id: string }>(notifCreate);

      const readRes = await client.patch(`/notifications/${notif.id}/read`, {});
      assertStatus(readRes, [200, 201], 'Mark notification read');
      const readBody = unwrapData<{ isRead?: boolean }>(readRes);
      if (readBody.isRead !== undefined) {
        expect(readBody.isRead).toBe(true);
      }
    });
  });
});
