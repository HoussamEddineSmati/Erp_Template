import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  isWorkspaceReady,
  loadDatabaseModule,
  shouldRunLiveApi,
  shouldRunLiveDb,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { readTextRel } from '../helpers/workspace-inspector.js';
import {
  createStockItem,
  decodeJwtSub,
  extractArray,
  resolveSeededContext,
  withPgClient,
} from './_scenario-helpers.js';

interface SchemaModule {
  storageDriverEnum: { enumValues: string[] };
  attachments: Record<string, unknown>;
  notifications: Record<string, unknown>;
  auditLogs: Record<string, unknown>;
}

describe('Tier 4 Scenario S14: Attachments (Local/S3-MinIO) + Notifications + Approval Audit Compliance', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S14 Self-Hosted Storage, Telemetry & Schema Contracts',
    () => {
      it('verifies .env.example self-hosted storage & telemetry flags and Drizzle attachments/notifications/auditLogs schemas', async () => {
        const schema = await loadDatabaseModule<SchemaModule>('schema');

        const envExample = readTextRel('.env.example');
        expect(envExample).toMatch(/STORAGE_DRIVER\s*=\s*local/i);
        expect(envExample).toMatch(/S3_ENDPOINT/);
        expect(envExample).toMatch(/S3_BUCKET/);
        expect(envExample).toMatch(/NEXT_TELEMETRY_DISABLED\s*=\s*1/);

        expect(schema.storageDriverEnum.enumValues).toEqual(['LOCAL', 'S3']);
        for (const col of ['storageDriver', 'storageKey', 'mimeType', 'sizeBytes']) {
          expect(schema.attachments).toHaveProperty(col);
        }
        for (const col of ['titleEn', 'titleAr', 'bodyEn', 'bodyAr', 'isRead', 'readAt']) {
          expect(schema.notifications).toHaveProperty(col);
        }
        expect(schema.auditLogs).toHaveProperty('beforeData');
        expect(schema.auditLogs).toHaveProperty('afterData');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())(
    'Live S14 End-to-End Attachment, Notification & Immutable Audit Compliance',
    () => {
      it('uploads SHA-256 contract to high-value PO, dispatches & reads bilingual notification, approves PO, enforces read-only audit API, and verifies PG rows', async () => {
        const adminClient = new ErpApiClient();
        assertStatus(
          await adminClient.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login',
        );
        const ctx = await resolveSeededContext(adminClient);
        const tag = runTag('S14');

        const item = await createStockItem(clientOrAdmin(adminClient), ctx, tag, {
          standardCost: '1000.0000',
        });

        // High-value PO >= 5000.0000 requires FINANCE_MANAGER approval
        const poRes = await adminClient.post('/purchasing/documents', {
          docType: 'ORDER',
          partnerId: ctx.supplierId,
          warehouseId: ctx.whRydId,
          docDate: '2026-11-29',
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '6.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
        });
        assertStatus(poRes, [200, 201], 'Create high-value PO');
        const po = unwrapData<{ id: string }>(poRes);

        const contractBytes = `Supplier Agreement ${tag} — Self-Hosted Storage Check`;
        const expectedSha = crypto.createHash('sha256').update(contractBytes).digest('hex');
        const form = new FormData();
        form.append('file', new Blob([contractBytes], { type: 'text/plain' }), `${tag}-contract.txt`);
        form.append('entityType', 'purchase_document');
        form.append('entityId', po.id);

        const attRes = await adminClient.post('/attachments', form);
        assertStatus(attRes, [200, 201], 'Upload PO attachment');
        const att = unwrapData<{ id: string }>(attRes);

        const listAttRes = await adminClient.get(
          `/attachments?entityType=purchase_document&entityId=${encodeURIComponent(po.id)}`,
        );
        assertStatus(listAttRes, 200, 'List PO attachments');
        expect(extractArray<{ id: string }>(listAttRes).some((a) => a.id === att.id)).toBe(true);

        const dlRes = await adminClient.get(`/attachments/${att.id}/download`);
        assertStatus(dlRes, 200, 'Download PO attachment');
        expect(crypto.createHash('sha256').update(dlRes.rawText).digest('hex')).toBe(expectedSha);

        const subRes = await adminClient.post(`/purchasing/documents/${po.id}/submit`, {});
        assertStatus(subRes, [200, 201], 'Submit high-value PO');
        expect(unwrapData<{ status: string }>(subRes).status).toBe('PENDING_APPROVAL');

        // Dispatch, list & mark-read bilingual notification as admin@erp.local (holds notifications:message:*),
        // while finance@erp.local (FINANCE_MANAGER) executes the PO approval step.
        const adminToken = adminClient.getContext().accessToken ?? '';
        const adminUserId = decodeJwtSub(adminToken);
        expect(adminUserId).toBeTruthy();

        const notifCreate = await adminClient.post('/notifications', {
          userId: adminUserId,
          titleEn: `PO Approval Needed ${tag}`,
          titleAr: `مطلوب اعتماد أمر شراء ${tag}`,
          bodyEn: `Please review and approve PO ${tag}`,
          bodyAr: `يرجى مراجعة واعتماد أمر الشراء ${tag}`,
          entityType: 'purchase_document',
          entityId: po.id,
        });
        assertStatus(notifCreate, [200, 201], 'Create bilingual notification');
        const notif = unwrapData<{ id: string }>(notifCreate);

        const adminNotifs = await adminClient.get('/notifications');
        assertStatus(adminNotifs, 200, 'Admin list notifications');
        expect(extractArray<{ id: string }>(adminNotifs).some((n) => n.id === notif.id)).toBe(true);

        const readRes = await adminClient.patch(`/notifications/${notif.id}/read`, {});
        assertStatus(readRes, [200, 201], 'Mark notification read');

        const finClient = new ErpApiClient();
        assertStatus(
          await finClient.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'finance@erp.local login',
        );

        const approveRes = await finClient.post(`/purchasing/documents/${po.id}/approve`, {
          comment: `Contract verified ${tag}`,
        });
        assertStatus(approveRes, [200, 201], 'Finance Manager approve PO');
        expect(unwrapData<{ status: string }>(approveRes).status).toBe('APPROVED');

        const auditRes = await adminClient.get(`/audit?entityId=${encodeURIComponent(po.id)}`);
        assertStatus(auditRes, 200, 'Fetch PO audit logs');
        const auditLogs = extractArray<{ id: string }>(auditRes);
        expect(auditLogs.length).toBeGreaterThanOrEqual(2);

        const firstLogId = auditLogs[0]?.id;
        if (firstLogId) {
          const patchAudit = await adminClient.patch(`/audit/${firstLogId}`, { action: 'TAMPER' });
          assertErrorEnvelope(patchAudit, [404, 405], 'Audit logs cannot be patched');
          const delAudit = await adminClient.delete(`/audit/${firstLogId}`);
          assertErrorEnvelope(delAudit, [404, 405], 'Audit logs cannot be deleted');
        }

        await withPgClient(async (pg) => {
          const attDb = await pg.query<{ id: string }>(
            `SELECT id FROM attachments WHERE id = $1`,
            [att.id],
          );
          expect(attDb.rows.length).toBe(1);

          const notifDb = await pg.query<{ is_read: boolean }>(
            `SELECT is_read FROM notifications WHERE id = $1`,
            [notif.id],
          );
          expect(notifDb.rows[0]?.is_read).toBe(true);

          const auditDb = await pg.query<{ id: string }>(
            `SELECT id FROM audit_logs WHERE entity_id = $1`,
            [po.id],
          );
          expect(auditDb.rows.length).toBeGreaterThanOrEqual(2);
        });
      });
    },
  );
});

function clientOrAdmin(c: ErpApiClient): ErpApiClient {
  return c;
}
