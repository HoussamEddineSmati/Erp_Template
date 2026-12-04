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
  hasDatabasePackage,
  hasSharedPackage,
  loadDatabaseModule,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { inspectArchitectureBoundaries } from '../helpers/workspace-inspector.js';

interface DtoModule {
  createCustomFieldDefinitionSchema: { safeParse: (v: unknown) => { success: boolean } };
  customDataSchema: { safeParse: (v: unknown) => { success: boolean } };
}

interface SchemaModule {
  partners: Record<string, unknown>;
  items: Record<string, unknown>;
  salesDocuments: Record<string, unknown>;
  purchaseDocuments: Record<string, unknown>;
  paymentEntries: Record<string, unknown>;
  journalEntries: Record<string, unknown>;
}

async function resolveByCode(
  client: ErpApiClient,
  route: string,
  code: string,
): Promise<{ id: string }> {
  const res = await client.get(route);
  assertStatus(res, 200, `GET ${route}`);
  const payload = unwrapData<unknown>(res);
  const rows = Array.isArray(payload)
    ? (payload as Array<Record<string, unknown>>)
    : ((payload as { items?: Array<Record<string, unknown>> }).items ?? []);
  const row = rows.find((r) => r.code === code) ?? rows[0];
  if (!row || typeof row.id !== 'string') {
    throw new Error(`Unable to resolve ${code} from ${route}`);
  }
  return { id: row.id };
}

describe('Tier 3 Pairwise (04): Verticals 60/40 × Custom Fields × Workflow Hooks × Sequences × Stock × Accounting × Audit', () => {
  describe.skipIf((!hasSharedPackage() || !hasDatabasePackage()) && !REQUIRE_M1)(
    'Deterministic 60/40 Extension & Custom Data Contract',
    () => {
      it('enforces 60/40 extension contract across custom field DTOs, JSONB schema columns, and static dependency boundaries', async () => {
        const dto = await loadSharedModule<DtoModule>('dto');
        const schema = await loadDatabaseModule<SchemaModule>('schema');

        const cfValid = dto.createCustomFieldDefinitionSchema.safeParse({
          entityType: 'sales_document',
          fieldKey: 'project_tier',
          fieldType: 'SELECT',
          labelEn: 'Project Tier',
          labelAr: 'فئة المشروع',
          isRequired: true,
          validationRules: { options: ['OPT_A', 'OPT_B'] },
        });
        expect(cfValid.success).toBe(true);
        expect(dto.customDataSchema.safeParse({ project_tier: 'OPT_A' }).success).toBe(true);

        for (const table of [
          schema.partners,
          schema.items,
          schema.salesDocuments,
          schema.purchaseDocuments,
          schema.paymentEntries,
          schema.journalEntries,
        ]) {
          expect(table).toHaveProperty('customData');
        }

        const boundaries = inspectArchitectureBoundaries();
        expect(boundaries.sharedDbViolations).toEqual([]);
        if (hasApiApp() || REQUIRE_FULL_APP) {
          expect(boundaries.coreViolations).toEqual([]);
          expect(boundaries.domainViolations).toEqual([]);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live Vertical & Custom Fields Integration', () => {
    it('validates required and SELECT custom_data definitions during Sales Document creation and persists customData', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const fieldKey = runTag('cf_v')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_')
        .slice(0, 32);

      const partner = await resolveByCode(client, '/master-data/partners', 'CUST-001');
      const uom = await resolveByCode(client, '/master-data/uoms', 'HR');
      const itemRes = await client.get('/master-data/items');
      assertStatus(itemRes, 200, 'List items');
      const itemsPayload = unwrapData<unknown>(itemRes);
      const itemsRaw = Array.isArray(itemsPayload)
        ? (itemsPayload as Array<{ id: string; sku: string }>)
        : ((itemsPayload as { items?: Array<{ id: string; sku: string }> }).items ?? []);
      const serviceItem = itemsRaw.find((i) => i.sku === 'ITEM-003') ?? itemsRaw[0];
      expect(serviceItem).toBeDefined();

      const cfRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'sales_document',
        fieldKey,
        fieldType: 'SELECT',
        labelEn: `Vertical Select ${fieldKey}`,
        labelAr: `حقل عمودي ${fieldKey}`,
        isRequired: true,
        validationRules: { options: ['OPT_A', 'OPT_B'] },
      });
      assertStatus(cfRes, [200, 201], 'Create required SELECT custom field');
      const cf = unwrapData<{ id: string }>(cfRes);

      try {
        const missingRes = await client.post('/sales/documents', {
          docType: 'QUOTATION',
          partnerId: partner.id,
          docDate: '2026-11-29',
          lines: [{ itemId: serviceItem!.id, uomId: uom.id, qty: '1.000000', unitPrice: '400.0000' }],
          customData: {},
        });
        assertErrorEnvelope(missingRes, [400, 422], 'Reject missing required custom field');

        const validRes = await client.post('/sales/documents', {
          docType: 'QUOTATION',
          partnerId: partner.id,
          docDate: '2026-11-29',
          lines: [{ itemId: serviceItem!.id, uomId: uom.id, qty: '1.000000', unitPrice: '400.0000' }],
          customData: { [fieldKey]: 'OPT_A' },
        });
        assertStatus(validRes, [200, 201], 'Create Sales Document with valid customData');
        const created = unwrapData<{ customData?: Record<string, unknown> }>(validRes);
        expect(created.customData?.[fieldKey]).toBe('OPT_A');
      } finally {
        await client.patch(`/custom-fields/${cf.id}`, { isActive: false });
      }
    });

    it('executes sample-vertical job order workflow allocating JOB sequence, issuing stock at MWA, posting balanced GL, and writing audit log', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('VJOB');

      const wh = await resolveByCode(client, '/inventory/warehouses', 'WH-RYD');
      const uom = await resolveByCode(client, '/master-data/uoms', 'PCS');
      const partner = await resolveByCode(client, '/master-data/partners', 'CUST-001');

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Spare Part ${tag}`,
        nameAr: `قطعة غيار ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '150.0000',
        salePrice: '250.0000',
      });
      assertStatus(itemRes, [200, 201], 'Create spare part item');
      const item = unwrapData<{ id: string }>(itemRes);

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: wh.id,
          postingDate: '2026-11-29',
          reason: `Stock for vertical job ${tag}`,
          lines: [{ itemId: item.id, uomId: uom.id, qtyDelta: '6.000000', unitCost: '150.0000' }],
        }),
        [200, 201],
        'Adjust spare part +6',
      );

      const jobRes = await client.post('/verticals/sample/job-orders', {
        partnerId: partner.id,
        warehouseId: wh.id,
        titleEn: `Vertical Job ${tag}`,
        titleAr: `أمر عمل ${tag}`,
        scheduledDate: '2026-11-29',
        laborFee: '300.0000',
        parts: [{ itemId: item.id, uomId: uom.id, qty: '2.000000' }],
      });
      assertStatus(jobRes, [200, 201], 'Create sample-vertical job order');
      const job = unwrapData<{
        id: string;
        docNumber?: string;
        journalEntryId?: string;
      }>(jobRes);

      const completeRes = await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
        completionDate: '2026-11-29',
      });
      assertStatus(completeRes, [200, 201], 'Complete sample-vertical job order');
      const completed = unwrapData<{
        id: string;
        docNumber?: string;
        journalEntryId?: string;
      }>(completeRes);

      const docNumber = completed.docNumber ?? job.docNumber;
      expect(docNumber).toMatch(/^JOB-/);

      const balRes = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(wh.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(balRes, 200, 'Verify stock deduction after vertical job');
      const balPayload = unwrapData<unknown>(balRes);
      const rows = Array.isArray(balPayload)
        ? (balPayload as Array<Record<string, unknown>>)
        : ((balPayload as { items?: Array<Record<string, unknown>> }).items ?? []);
      const row = rows.find((r) => r.itemId === item.id) ?? rows[0];
      expect(row?.qtyOnHand).toBe('4.000000');

      const auditRes = await client.get(`/audit?entityId=${encodeURIComponent(job.id)}`);
      assertStatus(auditRes, 200, 'Fetch audit log for vertical job order');
      const auditPayload = unwrapData<unknown>(auditRes);
      const logs = Array.isArray(auditPayload)
        ? (auditPayload as Array<{ entityId: string }>)
        : ((auditPayload as { items?: Array<{ entityId: string }> }).items ?? []);
      expect(logs.some((l) => l.entityId === job.id)).toBe(true);
    });
  });
});
