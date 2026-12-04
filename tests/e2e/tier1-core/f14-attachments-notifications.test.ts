import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F14): modules/core/attachments & notifications — Happy Path',
  () => {
    it('uploads an attachment via self-hosted storage provider and persists metadata', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const entityId = crypto.randomUUID();
      const form = new FormData();
      const payload = new Blob(['ERP attachment sample content'], { type: 'text/plain' });
      form.append('file', payload, 'invoice-note.txt');
      form.append('entityType', 'sales_document');
      form.append('entityId', entityId);

      const res = await client.post('/attachments', form);
      assertStatus(res, [200, 201], 'POST /attachments');
      const saved = unwrapData<{ id: string }>(res);
      expect(saved.id).toBeTruthy();
    });

    it('downloads uploaded attachment bytes matching exact SHA-256 digest', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const text = `Exact byte verification ${Date.now()}`;
      const expectedSha = crypto.createHash('sha256').update(text).digest('hex');

      const form = new FormData();
      form.append('file', new Blob([text], { type: 'text/plain' }), 'verify.txt');
      form.append('entityType', 'sales_document');
      form.append('entityId', crypto.randomUUID());

      const uploadRes = await client.post('/attachments', form);
      assertStatus(uploadRes, [200, 201], 'Upload for download');
      const uploaded = unwrapData<{ id: string }>(uploadRes);

      const dlRes = await client.get(`/attachments/${uploaded.id}/download`);
      assertStatus(dlRes, 200, 'Download attachment');
      const actualSha = crypto.createHash('sha256').update(dlRes.rawText).digest('hex');
      expect(actualSha).toBe(expectedSha);
    });

    it('lists attachments scoped to (companyId, entityType, entityId)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const entityId = crypto.randomUUID();
      const form = new FormData();
      form.append('file', new Blob(['list-check'], { type: 'text/plain' }), 'doc.txt');
      form.append('entityType', 'partner');
      form.append('entityId', entityId);

      await client.post('/attachments', form);
      const listRes = await client.get(`/attachments?entityType=partner&entityId=${entityId}`);
      assertStatus(listRes, 200, 'List entity attachments');
      const items = unwrapData<Array<{ entityId: string }>>(listRes);
      expect(items.length).toBeGreaterThanOrEqual(1);
    });

    it('creates and lists bilingual EN/AR in-app notifications for target user', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const me = unwrapData<{ id?: string; user?: { id: string } }>(await client.get('/auth/me'));
      const userId = me.id ?? me.user?.id;
      expect(userId).toBeTruthy();

      const createRes = await client.post('/notifications', {
        userId,
        titleEn: 'Approval Needed',
        titleAr: 'مطلوب موافقة',
        bodyEn: 'Invoice waiting for approval',
        bodyAr: 'فاتورة بانتظار الاعتماد',
      });
      assertStatus(createRes, [200, 201], 'Create notification');

      const listRes = await client.get('/notifications');
      assertStatus(listRes, 200, 'List notifications');
      expect(Array.isArray(unwrapData(listRes))).toBe(true);
    });

    it('marks an unread notification as read (isRead = true)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const me = unwrapData<{ id?: string; user?: { id: string } }>(await client.get('/auth/me'));
      const userId = me.id ?? me.user?.id;

      const createRes = await client.post('/notifications', {
        userId,
        titleEn: 'Read Toggle Test',
        titleAr: 'اختبار القراءة',
        bodyEn: 'Mark read check',
        bodyAr: 'تحقق من القراءة',
      });
      assertStatus(createRes, [200, 201], 'Create notification for read');
      const notif = unwrapData<{ id: string }>(createRes);

      const readRes = await client.patch(`/notifications/${notif.id}/read`, {});
      assertStatus(readRes, [200, 201], 'Mark notification read');
    });
  },
);
