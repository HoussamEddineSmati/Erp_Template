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
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { extractArray, resolveSeededContext } from './_scenario-helpers.js';

interface LifecycleModule {
  resolveActionTargetStatus: (
    from: string,
    action: string,
    options?: { requiresApproval?: boolean },
  ) => string;
}

interface DtoModule {
  createWorkflowDefinitionSchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S08: Multi-Step Approval Threshold, Rejection, Resubmission & Audit Timeline', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S08 Approval Lifecycle & Multi-Step DTO Contract',
    () => {
      it('verifies SUBMIT/REJECT/RESUBMIT/APPROVE/POST lifecycle and 2-step createWorkflowDefinitionSchema validation', async () => {
        const lifecycle = await loadSharedModule<LifecycleModule>('document-lifecycle');
        const dto = await loadSharedModule<DtoModule>('dto');

        expect(
          lifecycle.resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: true }),
        ).toBe('PENDING_APPROVAL');
        expect(lifecycle.resolveActionTargetStatus('PENDING_APPROVAL', 'REJECT')).toBe('DRAFT');
        expect(
          lifecycle.resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: true }),
        ).toBe('PENDING_APPROVAL');
        expect(lifecycle.resolveActionTargetStatus('PENDING_APPROVAL', 'APPROVE')).toBe('APPROVED');
        expect(lifecycle.resolveActionTargetStatus('APPROVED', 'POST')).toBe('POSTED');
        expect(
          lifecycle.resolveActionTargetStatus('DRAFT', 'SUBMIT', { requiresApproval: false }),
        ).toBe('APPROVED');

        const role1 = '11111111-1111-4111-8111-111111111111';
        const role2 = '22222222-2222-4222-8222-222222222222';
        expect(
          dto.createWorkflowDefinitionSchema.safeParse({
            docType: 'PAYMENT_ENTRY',
            nameEn: 'Two-Step Treasury Approval',
            nameAr: 'اعتماد خزينة من خطوتين',
            minAmount: '10000.0000',
            steps: [
              {
                stepOrder: 1,
                roleId: role1,
                actionLabelEn: 'Supervisor Check',
                actionLabelAr: 'مراجعة المشرف',
                requireComment: false,
              },
              {
                stepOrder: 2,
                roleId: role2,
                actionLabelEn: 'Finance Manager Final Approval',
                actionLabelAr: 'الاعتماد النهائي للمدير المالي',
                requireComment: true,
              },
            ],
          }).success,
        ).toBe(true);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S08 Approval Routing, Rejection & Resubmission', () => {
    it('routes high-value Payment Entry (>= 10,000) through FINANCE_MANAGER reject -> resubmit -> approve -> post while below-threshold bypasses approval', async () => {
      const adminClient = new ErpApiClient();
      assertStatus(
        await adminClient.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(adminClient);
      const tag = runTag('S08');

      // Below-threshold Payment Entry (< 10000.0000) bypasses pending approval
      const lowPayRes = await adminClient.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: ctx.customerId,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '500.0000',
        memo: `Below threshold ${tag}`,
        allocations: [],
      });
      assertStatus(lowPayRes, [200, 201], 'Create below-threshold payment');
      const lowPay = unwrapData<{ id: string }>(lowPayRes);
      const lowSub = await adminClient.post(`/treasury/payments/${lowPay.id}/submit`, {});
      assertStatus(lowSub, [200, 201], 'Submit below-threshold payment');
      expect(unwrapData<{ status: string }>(lowSub).status).toBe('APPROVED');

      // High-value Payment Entry (>= 10000.0000) requires FINANCE_MANAGER with comment
      const highPayRes = await adminClient.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: ctx.customerId,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '15000.0000',
        memo: `High value approval ${tag}`,
        allocations: [],
      });
      assertStatus(highPayRes, [200, 201], 'Create high-value payment');
      const highPay = unwrapData<{ id: string }>(highPayRes);

      const subRes = await adminClient.post(`/treasury/payments/${highPay.id}/submit`, {});
      assertStatus(subRes, [200, 201], 'Submit high-value payment');
      expect(unwrapData<{ status: string }>(subRes).status).toBe('PENDING_APPROVAL');

      // Unauthorized JED user cannot approve FINANCE_MANAGER step
      const jedClient = new ErpApiClient();
      assertStatus(
        await jedClient.loginCached('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'jeddah@erp.local login',
      );
      const unauthApprove = await jedClient.post(`/treasury/payments/${highPay.id}/approve`, {
        comment: 'Unauthorized attempt',
      });
      assertErrorEnvelope(unauthApprove, [403], 'Reject unauthorized APPROVE by jeddah@erp.local');

      // Finance Manager rejects with comment -> returns to DRAFT
      const finClient = new ErpApiClient();
      assertStatus(
        await finClient.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'finance@erp.local login',
      );
      const rejRes = await finClient.post(`/treasury/payments/${highPay.id}/reject`, {
        comment: `Verify bank ref ${tag}`,
      });
      assertStatus(rejRes, [200, 201], 'Finance Manager REJECT');
      expect(unwrapData<{ status: string }>(rejRes).status).toBe('DRAFT');

      // Resubmit -> enforce blank comment rejection (requireComment=true) -> approve with comment -> post
      const resubRes = await adminClient.post(`/treasury/payments/${highPay.id}/submit`, {});
      assertStatus(resubRes, [200, 201], 'Resubmit payment');
      expect(unwrapData<{ status: string }>(resubRes).status).toBe('PENDING_APPROVAL');

      const blankApprove = await finClient.post(`/treasury/payments/${highPay.id}/approve`, {});
      assertErrorEnvelope(blankApprove, [400, 422], 'Reject blank comment when requireComment=true');
      const okApprove = await finClient.post(`/treasury/payments/${highPay.id}/approve`, {
        comment: `Bank reference verified ${tag}`,
      });
      assertStatus(okApprove, [200, 201], 'Finance Manager APPROVE with comment');

      const postRes = await finClient.post(`/treasury/payments/${highPay.id}/post`, {});
      assertStatus(postRes, [200, 201], 'Post approved high-value payment');
      expect(unwrapData<{ status: string }>(postRes).status).toBe('POSTED');

      const auditRes = await adminClient.get(`/audit?entityId=${encodeURIComponent(highPay.id)}`);
      assertStatus(auditRes, 200, 'Fetch audit timeline for high-value payment');
      const logs = extractArray<{ action?: string }>(auditRes);
      expect(logs.length).toBeGreaterThanOrEqual(3);
      expect(auditRes.rawText).toContain(`Verify bank ref ${tag}`);
    });
  });
});
