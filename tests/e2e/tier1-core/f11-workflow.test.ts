import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F11): modules/core/workflow Approval Rules & Lifecycle Transitions — Happy Path',
  () => {
    it('creates a workflow definition with ordered approval steps and min_amount threshold', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const rolesRes = await client.get('/iam/roles');
      assertStatus(rolesRes, 200, 'Fetch roles for workflow step');
      const roles = unwrapData<Array<{ id: string; code: string }>>(rolesRes);
      expect(roles.length).toBeGreaterThan(0);

      const docType = runTag('WF_DOC').slice(0, 24);
      const adminRole = roles.find((r) => r.code === 'ADMIN') ?? roles[0];
      expect(adminRole).toBeDefined();
      const wfRes = await client.post('/workflows', {
        companyId: client.getContext().companyId,
        docType,
        name: `Workflow ${docType}`,
        steps: [
          {
            stepOrder: 1,
            roleId: adminRole!.id,
            minAmount: '1000.0000',
          },
        ],
      });
      assertStatus(wfRes, [200, 201], 'POST /workflows');
    });

    it('transitions document DRAFT -> PENDING_APPROVAL on SUBMIT', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docId = crypto.randomUUID();
      const res = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'DRAFT',
        action: 'SUBMIT',
        amount: '15000.0000',
      });
      assertStatus(res, [200, 201], 'Workflow SUBMIT');
      const body = unwrapData<{ status?: string; nextStatus?: string }>(res);
      expect(body.status ?? body.nextStatus).toBe('PENDING_APPROVAL');
    });

    it('transitions PENDING_APPROVAL -> APPROVED when authorized role executes APPROVE', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const roles = unwrapData<Array<{ id: string; code: string }>>(await client.get('/iam/roles'));
      const adminRole = roles.find((r) => r.code === 'ADMIN');
      expect(adminRole).toBeDefined();
      const docType = runTag('WF_APP').slice(0, 24);
      assertStatus(
        await client.post('/workflows', {
          companyId: client.getContext().companyId,
          docType,
          name: `Approve ${docType}`,
          steps: [{ stepOrder: 1, roleId: adminRole!.id, minAmount: '1000.0000' }],
        }),
        [200, 201],
        'Create approval workflow for ADMIN role',
      );

      const docId = crypto.randomUUID();
      const res = await client.post('/workflows/transition', {
        docType,
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'APPROVE',
        amount: '5000.0000',
      });
      assertStatus(res, [200, 201], 'Workflow APPROVE');
      const body = unwrapData<{ status?: string; nextStatus?: string }>(res);
      expect(body.status ?? body.nextStatus).toBe('APPROVED');
    });

    it('transitions PENDING_APPROVAL -> DRAFT on REJECT with review comment', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docId = crypto.randomUUID();
      const res = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'PENDING_APPROVAL',
        action: 'REJECT',
        amount: '15000.0000',
        comment: 'Missing PO reference',
      });
      assertStatus(res, [200, 201], 'Workflow REJECT');
      const body = unwrapData<{ status?: string; nextStatus?: string }>(res);
      expect(body.status ?? body.nextStatus).toBe('DRAFT');
    });

    it('transitions APPROVED -> POSTED -> REVERSED cleanly', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const docId = crypto.randomUUID();
      const postRes = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'APPROVED',
        action: 'POST',
      });
      assertStatus(postRes, [200, 201], 'Workflow POST');
      expect(unwrapData<{ status?: string; nextStatus?: string }>(postRes).status ?? unwrapData<{ nextStatus?: string }>(postRes).nextStatus).toBe('POSTED');

      const revRes = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId,
        currentStatus: 'POSTED',
        action: 'REVERSE',
        comment: 'Customer cancellation',
      });
      assertStatus(revRes, [200, 201], 'Workflow REVERSE');
      expect(unwrapData<{ status?: string; nextStatus?: string }>(revRes).status ?? unwrapData<{ nextStatus?: string }>(revRes).nextStatus).toBe('REVERSED');
    });
  },
);
