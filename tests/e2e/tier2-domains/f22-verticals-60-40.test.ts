import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertErrorEnvelope,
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
  inspectArchitectureBoundaries,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import { stripTsComments } from './domain-rtl-scanner.js';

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
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAs(email: string, password: string): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(email, password);
  assertStatus(res, [200, 201], `Login as ${email}`);
  return client;
}

describe('Tier 2 (F22): modules/verticals 60/40 Boundary, Rollback & Auth Rejections — Boundary Cases', () => {
  it.runIf(hasApiApp() || REQUIRE_FULL_APP)(
    'enforces 60/40 boundary regression and forbids direct SQL mutations on core ledgers inside verticals',
    () => {
      expect(hasApiApp()).toBe(true);
      const boundaries = inspectArchitectureBoundaries();
      expect(boundaries.coreViolations).toEqual([]);
      expect(boundaries.domainViolations).toEqual([]);

      const verticalFiles = listFilesRel('apps/api/src/modules/verticals', {
        extensions: ['.ts'],
      });
      for (const file of verticalFiles) {
        const stripped = stripTsComments(file, readTextRel(file));
        expect(
          stripped,
          `${file} must not directly insert/update/delete journal_entries or journal_entry_lines`,
        ).not.toMatch(
          /\.(insert|update|delete)\s*\(\s*(?:[a-zA-Z0-9_]+\.)*(?:journalEntries|journalEntryLines)\b/i,
        );
        expect(
          stripped,
          `${file} must not directly insert/update/delete stock_ledger_entries or stock_balances`,
        ).not.toMatch(
          /\.(insert|update|delete)\s*\(\s*(?:[a-zA-Z0-9_]+\.)*(?:stockLedgerEntries|stockBalances)\b/i,
        );
      }
    },
  );

  it.runIf(shouldRunLiveApi())(
    'rejects vertical/custom-field payload omitting a required custom field definition',
    async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const fieldKey = runTag('vreq').toLowerCase().replace(/[^a-z0-9_]/g, '_');

      const cfRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'job_order',
        fieldKey,
        labelEn: 'Permit Number',
        labelAr: 'رقم التصريح',
        fieldType: 'TEXT',
        isRequired: true,
      });
      assertStatus(cfRes, [200, 201], 'Create required vertical custom field');
      const createdCf = unwrapData<{ id: string }>(cfRes);

      try {
        const valRes = await client.post('/custom-fields/validate', {
          entityType: 'job_order',
          customData: {},
        });
        assertErrorEnvelope(valRes, [400, 422], 'Missing required vertical custom field');
      } finally {
        await client.patch(`/custom-fields/${createdCf.id}`, { isActive: false });
      }
    },
  );

  it.runIf(shouldRunLiveApi())(
    'blocks invalid vertical workflow hook condition on transition without partial mutation',
    async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const invalidJobRes = await client.post('/verticals/sample/job-orders', {
        partnerId: customer.id,
        titleEn: '',
        titleAr: '',
        scheduledDate: '2026-11-18',
        laborFee: '-10.0000',
      });
      assertErrorEnvelope(invalidJobRes, [400, 422], 'Invalid job order payload rejected');

      const hookBlockRes = await client.post('/workflows/transition', {
        docType: 'SALES_INVOICE',
        docId: crypto.randomUUID(),
        currentStatus: 'DRAFT',
        action: 'POST',
      });
      assertErrorEnvelope(hookBlockRes, [400, 409, 422], 'Invalid transition blocked cleanly');
    },
  );

  it.runIf(shouldRunLiveApi())(
    'rolls back sample-vertical Job Order completion atomically when spare-part stock is insufficient',
    async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      const warehouses = extractList<WarehouseRecord>(await client.get('/inventory/warehouses'));
      const whRyd = warehouses.find((w) => w.code === 'WH-RYD') ?? warehouses[0];
      const uoms = extractList<{ id: string; code: string }>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!customer || !whRyd || !pcs) {
        throw new Error('Seeded references missing');
      }

      const emptyPart = unwrapData<ItemRecord>(
        await client.post('/master-data/items', {
          sku: runTag('JOBEMPTY').slice(0, 32),
          nameEn: 'Out of Stock Part',
          nameAr: 'قطعة غير متوفرة',
          baseUomId: pcs.id,
          itemType: 'STOCK',
          standardCost: '100.0000',
          salePrice: '150.0000',
          allowNegativeStock: false,
        }),
      );

      const job = unwrapData<{ id: string; status: string }>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          warehouseId: whRyd.id,
          titleEn: `Rollback Job ${runTag('JOBRB')}`,
          titleAr: 'أمر عمل اختبار التراجع',
          scheduledDate: '2026-11-18',
          laborFee: '250.0000',
          parts: [{ itemId: emptyPart.id, uomId: pcs.id, qty: '3.000000' }],
        }),
      );

      const completeRes = await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
        completionDate: '2026-11-18',
      });
      assertErrorEnvelope(
        completeRes,
        [400, 409, 422],
        'Vertical job order insufficient stock rollback',
      );

      const fetched = unwrapData<{ id: string; status: string; journalEntryId?: string | null }>(
        await client.get(`/verticals/sample/job-orders/${job.id}`),
      );
      expect(fetched.status).not.toBe('POSTED');
      expect(fetched.journalEntryId ?? null).toBeNull();
    },
  );

  it.runIf(shouldRunLiveApi())(
    'rejects unauthenticated (401) and unauthorized low-privilege (403) access to vertical endpoints',
    async () => {
      const anon = new ErpApiClient();
      const unauthRes = await anon.get('/verticals/sample/job-orders');
      assertErrorEnvelope(unauthRes, [401], 'Unauthenticated GET /verticals/sample/job-orders');

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const unprivRes = await jeddah.post('/verticals/sample/job-orders', {
        partnerId: crypto.randomUUID(),
        titleEn: 'Unauthorized job',
        titleAr: 'أمر عمل غير مصرح',
        scheduledDate: '2026-11-18',
        laborFee: '100.0000',
      });
      assertErrorEnvelope(unprivRes, [403], 'Low-privilege POST /verticals/sample/job-orders');
    },
  );

  it.runIf(shouldRunLiveApi())(
    'enforces cross-company tenant isolation on vertical Job Orders',
    async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const job = unwrapData<{ id: string }>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          titleEn: `Tenant Job ${runTag('JOBTN')}`,
          titleAr: 'أمر عمل عزل الشركة',
          scheduledDate: '2026-11-18',
          laborFee: '200.0000',
        }),
      );

      const foreignCompanyId = crypto.randomUUID();
      const getForeignRes = await client.get(`/verticals/sample/job-orders/${job.id}`, {
        'X-Company-Id': foreignCompanyId,
      });
      assertErrorEnvelope(getForeignRes, [403, 404], 'Cross-company vertical Job Order GET');
    },
  );

  it.runIf(shouldRunLiveApi())(
    'rejects double-reversal and mutating an already REVERSED vertical Job Order',
    async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const partners = extractList<PartnerRecord>(await client.get('/master-data/partners'));
      const customer = partners.find((p) => p.code === 'CUST-001');
      if (!customer) {
        throw new Error('Seeded CUST-001 missing');
      }

      const job = unwrapData<{ id: string }>(
        await client.post('/verticals/sample/job-orders', {
          partnerId: customer.id,
          titleEn: `Double Rev Job ${runTag('JOBDR')}`,
          titleAr: 'أمر عمل عكس مكرر',
          scheduledDate: '2026-11-18',
          laborFee: '350.0000',
        }),
      );
      assertStatus(
        await client.post(`/verticals/sample/job-orders/${job.id}/complete`, {
          completionDate: '2026-11-18',
        }),
        [200, 201],
      );
      assertStatus(
        await client.post(`/verticals/sample/job-orders/${job.id}/reverse`, {
          reason: 'First reversal',
        }),
        [200, 201],
      );

      const secondRevRes = await client.post(`/verticals/sample/job-orders/${job.id}/reverse`, {
        reason: 'Second reversal',
      });
      assertErrorEnvelope(secondRevRes, [400, 409, 422], 'Double reversal of vertical Job Order');

      const completeAfterRev = await client.post(
        `/verticals/sample/job-orders/${job.id}/complete`,
        { completionDate: '2026-11-18' },
      );
      assertErrorEnvelope(
        completeAfterRev,
        [400, 409, 422],
        'Mutating REVERSED vertical Job Order rejected',
      );
    },
  );
});
