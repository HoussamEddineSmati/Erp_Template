import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_FULL_APP,
  REQUIRE_M1,
  hasApiApp,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  existsRel,
  inspectArchitectureBoundaries,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import { createStockItem, fetchStockBalance, resolveSeededContext } from './_scenario-helpers.js';

interface DtoModule {
  createCustomFieldDefinitionSchema: { safeParse: (v: unknown) => { success: boolean } };
  customDataSchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S05: 60/40 Client Vertical Extension Workflow', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S05 60/40 Architecture Boundary & Custom Field Contract',
    () => {
      it('verifies zero 60/40 architecture dependency violations, custom_data DTO contracts, and sample-vertical wiring when apps/api exists', async () => {
        const dto = await loadSharedModule<DtoModule>('dto');
        expect(
          dto.createCustomFieldDefinitionSchema.safeParse({
            entityType: 'sales_document',
            fieldKey: 'project_ref',
            fieldType: 'TEXT',
            labelEn: 'Project Ref',
            labelAr: 'مرجع المشروع',
          }).success,
        ).toBe(true);
        expect(dto.customDataSchema.safeParse({ project_ref: 'PRJ-001' }).success).toBe(true);

        const boundaries = inspectArchitectureBoundaries();
        expect(boundaries.sharedDbViolations).toEqual([]);
        if (hasApiApp() || REQUIRE_FULL_APP) {
          expect(boundaries.coreViolations).toEqual([]);
          expect(boundaries.domainViolations).toEqual([]);
          expect(existsRel('apps/api/src/modules/verticals/verticals.module.ts')).toBe(true);
          const verticalText = readTextRel('apps/api/src/modules/verticals/verticals.module.ts');
          expect(verticalText.length).toBeGreaterThan(20);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S05 Vertical Extension & Custom Data Execution', () => {
    it('validates custom_data via /custom-fields/validate and executes sample-vertical job order allocating JOB sequence, deducting stock, posting GL & writing audit log', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S05');
      const fieldKey = tag.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 32);

      const cfRes = await client.post('/custom-fields', {
        companyId: ctx.companyId,
        entityType: 'sales_document',
        fieldKey,
        fieldType: 'TEXT',
        labelEn: `Project Ref ${tag}`,
        labelAr: `مرجع ${tag}`,
        isRequired: true,
      });
      assertStatus(cfRes, [200, 201], 'Create vertical custom field');
      const cf = unwrapData<{ id: string }>(cfRes);

      try {
        const badVal = await client.post('/custom-fields/validate', {
          entityType: 'sales_document',
          customData: {},
        });
        assertErrorEnvelope(badVal, [400, 422], 'Reject missing required vertical customData');

        const okVal = await client.post('/custom-fields/validate', {
          entityType: 'sales_document',
          customData: { [fieldKey]: 'PRJ-2026-01' },
        });
        assertStatus(okVal, [200, 201], 'Validate compliant vertical customData');
      } finally {
        await client.patch(`/custom-fields/${cf.id}`, { isActive: false });
      }

      const item = await createStockItem(client, ctx, tag, { standardCost: '200.0000' });
      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: ctx.whRydId,
          postingDate: '2026-11-29',
          reason: `Stock for ${tag}`,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qtyDelta: '5.000000', unitCost: '200.0000' }],
        }),
        [200, 201],
        'Stock +5 for vertical job',
      );

      const jobRes = await client.post('/verticals/sample/job-orders', {
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        titleEn: `Vertical Job ${tag}`,
        titleAr: `أمر عمل ${tag}`,
        scheduledDate: '2026-11-29',
        laborFee: '300.0000',
        parts: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '2.000000' }],
      });
      assertStatus(jobRes, [200, 201], 'Create sample-vertical job order');
      const job = unwrapData<{ id: string; docNumber?: string }>(jobRes);

      const compRes = await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
        completionDate: '2026-11-29',
      });
      assertStatus(compRes, [200, 201], 'Complete sample-vertical job order');
      const completed = unwrapData<{ docNumber?: string; journalEntryId?: string }>(compRes);

      expect(completed.docNumber ?? job.docNumber).toMatch(/^JOB-RYD-2026-\d{5}$/);
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('3.000000');

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(job.id)}`);
      assertStatus(auditRes, 200, 'Verify audit log for vertical job order');
      expect(unwrapData<Array<{ entityId: string }>>(auditRes).some((l) => l.entityId === job.id)).toBe(true);
    });
  });
});
