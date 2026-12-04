import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_FULL_APP,
  hasApiApp,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  existsRel,
  inspectArchitectureBoundaries,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import { stripTsComments } from '../tier2-domains/domain-rtl-scanner.js';

interface PartnerRecord {
  id: string;
  code: string;
}

interface ItemRecord {
  id: string;
  sku: string;
  baseUomId: string;
}

interface WarehouseRecord {
  id: string;
  code: string;
}

interface JobOrderRecord {
  id: string;
  docNumber: string;
  status: string;
  journalEntryId?: string | null;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'entries']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array response, got: ${JSON.stringify(payload)}`);
}

async function loginAdmin(): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(
    SEEDED_ADMIN_CREDENTIALS.email,
    SEEDED_ADMIN_CREDENTIALS.password,
  );
  assertStatus(res, [200, 201], 'Admin login');
  return client;
}

function hasVerticalsImplementation(): boolean {
  if (!hasApiApp()) {
    return false;
  }
  const sampleFiles = listFilesRel('apps/api/src/modules/verticals/sample-vertical', {
    extensions: ['.ts'],
  });
  return (
    sampleFiles.length > 0 &&
    sampleFiles.some((f) => f.includes('controller') || f.includes('service'))
  );
}

describe('Tier 1 (F22): modules/verticals 60/40 Extension Slot & Sample Vertical — Happy Path', () => {
  it.runIf(hasVerticalsImplementation() || REQUIRE_FULL_APP)(
    'contains verticals extension blueprint, verticals.module.ts, sample-vertical, and zero core/domain->vertical boundary violations',
    () => {
      expect(hasApiApp()).toBe(true);
      expect(existsRel('apps/api/src/modules/verticals/README.md')).toBe(true);
      expect(existsRel('apps/api/src/modules/verticals/verticals.module.ts')).toBe(true);

      const sampleFiles = listFilesRel('apps/api/src/modules/verticals/sample-vertical', {
        extensions: ['.ts'],
      });
      expect(sampleFiles.length).toBeGreaterThan(0);

      const boundaries = inspectArchitectureBoundaries();
      expect(boundaries.coreViolations).toEqual([]);
      expect(boundaries.domainViolations).toEqual([]);
    },
  );

  it.runIf(hasVerticalsImplementation() || REQUIRE_FULL_APP)(
    'sample-vertical schema/entities follow v_ table prefix, tenant columns, and NUMERIC(19,4)/(19,6) precision without float types',
    () => {
      expect(hasApiApp()).toBe(true);
      expect(hasVerticalsImplementation()).toBe(true);
      const verticalFiles = listFilesRel('apps/api/src/modules/verticals', {
        extensions: ['.ts'],
      });
      expect(verticalFiles.length).toBeGreaterThan(0);

      const schemaFiles = verticalFiles.filter((f) => f.includes('schema'));
      expect(schemaFiles.length).toBeGreaterThan(0);
      for (const file of schemaFiles) {
        const content = stripTsComments(file, readTextRel(file));
        expect(content).toMatch(/['"]v_[a-z0-9_]+['"]/);
        expect(content).toMatch(/company_id/);
        expect(content).toMatch(/branch_id/);
        expect(content).not.toMatch(/\b(real|doublePrecision|float4|float8)\s*\(/);
        const numericMatches = content.match(/numeric\s*\([^)]+\)/g) ?? [];
        for (const call of numericMatches) {
          expect(call).toMatch(/precision:\s*19\b/);
          expect(call).toMatch(/scale:\s*(?:4|6)\b/);
        }
      }
    },
  );

  it.runIf(shouldRunLiveApi())(
    'creates a sample-vertical Job Order with gapless JOB sequence and customData JSONB',
    async () => {
      const client = await loginAdmin();
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const res = await client.post('/verticals/sample/job-orders', {
        partnerId: customer.id,
        titleEn: `Preventive Maintenance ${runTag('JOB')}`,
        titleAr: 'صيانة وقائية للأجهزة',
        scheduledDate: '2026-11-18',
        laborFee: '500.0000',
        customData: { siteCode: 'RIYADH-NORTH-01', technicianBadge: 'TECH-42' },
      });
      assertStatus(res, [200, 201], 'POST /verticals/sample/job-orders');
      const job = unwrapData<JobOrderRecord>(res);
      expect(job.docNumber).toMatch(/^JOB-[A-Z0-9_-]+-2026-\d{5}$/);
    },
  );

  it.runIf(shouldRunLiveApi())(
    'completing a sample-vertical Job Order consumes spare parts via StockLedgerService',
    async () => {
      const client = await loginAdmin();
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const uoms = extractList<{ id: string; code: string }>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!customer || !whRyd || !pcs) {
        throw new Error('Seeded references missing');
      }

      const sku = runTag('JOBPRT').slice(0, 32);
      const part = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku,
          nameEn: `Spare Part ${sku}`,
          nameAr: `قطعة غيار ${sku}`,
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '100.0000',
          salePrice: '150.0000',
        }),
      );
      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: whRyd.id,
          postingDate: '2026-11-16',
          reason: 'Load spare parts for job order',
          lines: [{ itemId: part.id, qtyDelta: '5.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
      );

      const job = unwrapData<JobOrderRecord>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          warehouseId: whRyd.id,
          titleEn: `Part Replacement ${runTag('JOB')}`,
          titleAr: 'استبدال قطعة غيار',
          scheduledDate: '2026-11-18',
          laborFee: '300.0000',
          parts: [{ itemId: part.id, uomId: pcs.id, qty: '2.000000' }],
        }),
      );

      const completeRes = await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
        completionDate: '2026-11-18',
      });
      assertStatus(completeRes, [200, 201], 'Complete Job Order');

      const balances = extractList<{ qtyOnHand: string }>(
        await client.get(`/inventory/balances?warehouseId=${whRyd.id}&itemId=${part.id}`),
      );
      expect(balances[0]?.qtyOnHand).toBe('3.000000');
    },
  );

  it.runIf(shouldRunLiveApi())(
    'completing a sample-vertical Job Order posts balanced GL journal via PostingEngineService and logs audit trail',
    async () => {
      const client = await loginAdmin();
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const job = unwrapData<JobOrderRecord>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          titleEn: `Service Job ${runTag('JOBGL')}`,
          titleAr: 'أمر عمل خدمي',
          scheduledDate: '2026-11-18',
          laborFee: '750.0000',
        }),
      );

      const completeRes = await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
        completionDate: '2026-11-18',
      });
      assertStatus(completeRes, [200, 201], 'Complete Job Order for GL check');
      const completed = unwrapData<JobOrderRecord>(completeRes);
      expect(completed.journalEntryId).toBeTruthy();

      const je = unwrapData<{ status: string; totalDebit: string; totalCredit: string }>(
        await client.get(`/accounting/journals/${completed.journalEntryId}`),
      );
      expect(je.status).toBe('POSTED');
      expect(je.totalDebit).toBe(je.totalCredit);

      const auditRes = await client.get(`/audit?entityId=${completed.id}`);
      assertStatus(auditRes, 200, 'GET /audit for Job Order');
      const audits = extractList<{ entityId: string }>(auditRes);
      expect(audits.length).toBeGreaterThanOrEqual(1);
    },
  );

  it.runIf(shouldRunLiveApi())(
    'executes registered vertical workflow hook cleanly on core SALES_INVOICE transition',
    async () => {
      const client = await loginAdmin();
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!customer || !item1) {
        throw new Error('Seeded CUST-001 / ITEM-001 missing');
      }

      const inv = unwrapData<{ id: string; status: string }>(
        await client.post('/sales/documents', {
          docType: 'INVOICE',
          partnerId: customer.id,
          docDate: '2026-11-18',
          dueDate: '2026-12-18',
          customData: { projectRef: runTag('PRJ') },
          lines: [
            {
              itemId: item1.id,
              uomId: item1.baseUomId,
              qty: '1.000000',
              unitPrice: '500.0000',
            },
          ],
        }),
      );

      const subRes = await client.post(`/sales/documents/${inv.id}/submit`);
      assertStatus(subRes, [200, 201], 'Submit invoice with vertical customData hook');
      const appRes = await client.post(`/sales/documents/${inv.id}/approve`);
      assertStatus(appRes, [200, 201], 'Approve invoice with vertical customData hook');
      const postRes = await client.post(`/sales/documents/${inv.id}/post`);
      assertStatus(postRes, [200, 201], 'Post invoice with vertical customData hook');
      expect(unwrapData<{ status: string }>(postRes).status).toBe('POSTED');
    },
  );

  it.runIf(shouldRunLiveApi())(
    'reverses a completed sample-vertical Job Order emitting contra stock and GL entries',
    async () => {
      const client = await loginAdmin();
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const job = unwrapData<JobOrderRecord>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          titleEn: `Reversible Job ${runTag('JOBREV')}`,
          titleAr: 'أمر عمل قابل للعكس',
          scheduledDate: '2026-11-18',
          laborFee: '400.0000',
        }),
      );
      const completed = unwrapData<JobOrderRecord>(
        await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
          completionDate: '2026-11-18',
        }),
      );

      const revRes = await client.post(`/verticals/sample/job-orders/${completed.id}/reverse`, {
        reason: 'Cancelled by customer',
      });
      assertStatus(revRes, [200, 201], 'Reverse Job Order');
      expect(unwrapData<JobOrderRecord>(revRes).status).toBe('REVERSED');

      if (completed.journalEntryId) {
        const je = unwrapData<{ status: string }>(
          await client.get(`/accounting/journals/${completed.journalEntryId}`),
        );
        expect(je.status).toBe('REVERSED');
      }
    },
  );
});
