import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F14): modules/core/attachments & notifications Security & Bounds — Rejection Cases',
  () => {
    it('rejects disallowed executable MIME type uploads with HTTP 400 or 415', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const form = new FormData();
      form.append(
        'file',
        new Blob(['MZ-fake-executable'], { type: 'application/x-msdownload' }),
        'malware.exe',
      );
      form.append('entityType', 'sales_document');
      form.append('entityId', crypto.randomUUID());

      const res = await client.post('/attachments', form);
      assertErrorEnvelope(res, [400, 415, 422], 'Executable MIME upload rejected');
    });

    it('sanitizes or rejects path-traversal filenames (../../etc/passwd)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const form = new FormData();
      form.append('file', new Blob(['safe content'], { type: 'text/plain' }), '../../etc/passwd');
      form.append('entityType', 'partner');
      form.append('entityId', crypto.randomUUID());

      const res = await client.post('/attachments', form);
      if (res.ok) {
        const saved = unwrapData<{ fileName?: string; originalName?: string; storageKey?: string }>(res);
        const storedPath = `${saved.fileName ?? ''}${saved.storageKey ?? ''}`;
        expect(storedPath).not.toContain('..');
      } else {
        assertErrorEnvelope(res, [400, 422], 'Path traversal filename rejected');
      }
    });

    it('rejects cross-company attachment download attempts with HTTP 403 or 404', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const form = new FormData();
      form.append('file', new Blob(['tenant-secret'], { type: 'text/plain' }), 'secret.txt');
      form.append('entityType', 'partner');
      form.append('entityId', crypto.randomUUID());

      const up = await client.post('/attachments', form);
      assertStatus(up, [200, 201], 'Upload attachment for isolation test');
      const saved = unwrapData<{ id: string }>(up);

      client.setScope({ companyId: crypto.randomUUID() });
      const dl = await client.get(`/attachments/${saved.id}/download`);
      assertErrorEnvelope(dl, [403, 404], 'Cross-company attachment download denied');
    });

    it('rejects reading or marking another user notification as read', async () => {
      const admin = new ErpApiClient();
      await admin.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const me = unwrapData<{ id?: string; user?: { id: string } }>(await admin.get('/auth/me'));
      const adminId = me.id ?? me.user?.id;

      const created = await admin.post('/notifications', {
        userId: adminId,
        titleEn: 'Private Alert',
        titleAr: 'تنبيه خاص',
        bodyEn: 'Admin only',
        bodyAr: 'للمدير فقط',
      });
      assertStatus(created, [200, 201], 'Create notification for admin');
      const notif = unwrapData<{ id: string }>(created);

      const otherEmail = `${runTag('other').toLowerCase()}@alnoor.erp.local`;
      const otherUser = await admin.post('/iam/users', {
        email: otherEmail,
        password: 'Other@123456',
        fullNameEn: 'Other User',
        fullNameAr: 'مستخدم آخر',
        companyId: admin.getContext().companyId,
        branchId: admin.getContext().branchId,
        dataScope: 'OWN',
      });

      if (!otherUser.ok) {
        const unauth = new ErpApiClient();
        assertErrorEnvelope(
          await unauth.patch(`/notifications/${notif.id}/read`, {}),
          [401, 403],
          'Unauthenticated notification mark-read rejected',
        );
        return;
      }

      const otherClient = new ErpApiClient();
      await otherClient.login(otherEmail, 'Other@123456');
      const res = await otherClient.patch(`/notifications/${notif.id}/read`, {});
      assertErrorEnvelope(res, [403, 404], 'Cross-user notification modification denied');
    });

    it('rejects unauthenticated attachment and notification requests with HTTP 401', async () => {
      const anon = new ErpApiClient();
      assertErrorEnvelope(await anon.get('/attachments'), [401], 'Unauthenticated GET /attachments');
      assertErrorEnvelope(await anon.get('/notifications'), [401], 'Unauthenticated GET /notifications');
    });
  },
);
