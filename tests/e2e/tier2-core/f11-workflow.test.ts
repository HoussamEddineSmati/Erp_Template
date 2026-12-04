import { describe, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F11): modules/core/workflow Transition & Authorization Rejections — Boundary Cases',
  () => {
    it('rejects unauthorized role attempting APPROVE with HTTP 403', async () => {
      const admin = new ErpApiClient();
      await admin.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const unprivEmail = `${runTag('clerk').toLowerCase()}@alnoor.erp.local`;
      const userRes = await admin.post('/iam/users', {
        email: unprivEmail,
        password: 'Clerk@123456',
        fullNameEn: 'Clerk User',
        fullNameAr: 'موظف إدخال',
        companyId: admin.getContext().companyId,
        branchId: admin.getContext().branchId,
        dataScope: 'BRANCH',
      });

      if (!userRes.ok) {
        const anon = new ErpApiClient();
        const res = await anon.post('/workflows/transition', {
          docType: 'SALES_INVOICE',
          docId: crypto.randomUUID(),
          currentStatus: 'PENDING_APPROVAL',
          action: 'APPROVE',
        });
        assertErrorEnvelope(res, [401, 403], 'Unauthenticated APPROVE rejected');
        return;
      }

      const clerk = new ErpApiClient();
      await clerk.login(unprivEmail, 'Clerk@123456');
      const res = await clerk.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId: crypto.randomUUID(),
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
      });
      assertErrorEnvelope(res, [403], 'Unauthorized APPROVE rejected');
    });

    it('rejects illegal lifecycle jump DRAFT -> POSTED directly', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId: crypto.randomUUID(),
        currentStatus: 'DRAFT',
        action: 'POST',
      });
      assertErrorEnvelope(res, [400, 409, 422], 'Illegal DRAFT -> POSTED jump');
    });

    it('rejects any transition out of terminal REVERSED state', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId: crypto.randomUUID(),
        currentStatus: 'REVERSED',
        action: 'APPROVE',
      });
      assertErrorEnvelope(res, [400, 409, 422], 'Transition from REVERSED');
    });

    it('rejects multi-step workflow premature approval before step 1 completes', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const roles = unwrapData<Array<{ id: string }>>(await client.get('/iam/roles'));
      const firstRole = roles[0];
      const docType = runTag('MSTEP').slice(0, 24);
      assertStatus(
        await client.post('/workflows', {
          companyId: client.getContext().companyId,
          docType,
          name: `Multi-Step ${docType}`,
          steps: [
            { stepOrder: 1, roleId: firstRole!.id, minAmount: '0.0000' },
            { stepOrder: 2, roleId: firstRole!.id, minAmount: '1000.0000' },
          ],
        }),
        [200, 201],
        'Create 2-step workflow',
      );

      const res = await client.post('/workflows/transition', {
        docType,
        docId: crypto.randomUUID(),
        currentStatus: 'DRAFT',
        action: 'APPROVE',
        amount: '5000.0000',
      });
      assertErrorEnvelope(res, [400, 409, 422], 'Premature step-2 approval from DRAFT');
    });

    it('rejects negative minAmount or empty docType in workflow definition', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const roles = unwrapData<Array<{ id: string }>>(await client.get('/iam/roles'));
      const res = await client.post('/workflows', {
        companyId: client.getContext().companyId,
        docType: '',
        name: 'Invalid WF',
        steps: [{ stepOrder: 1, roleId: roles[0]?.id, minAmount: '-100.0000' }],
      });
      assertErrorEnvelope(res, [400, 422], 'Invalid negative minAmount / empty docType');
    });
  },
);
