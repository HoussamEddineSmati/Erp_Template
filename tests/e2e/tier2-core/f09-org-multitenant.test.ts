import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F9): modules/core/org Multi-Tenancy & Fiscal Period Constraints — Boundary & Rejection Cases',
  () => {
    it('rejects duplicate company or branch code within the same tenant with 409 or 400', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const dupCode = runTag('DUPB').slice(0, 16);
      const first = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: dupCode,
        nameEn: 'First Branch',
        nameAr: 'فرع أول',
      });
      assertStatus(first, [200, 201], 'First branch creation');

      const second = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: dupCode,
        nameEn: 'Duplicate Branch',
        nameAr: 'فرع مكرر',
      });
      assertErrorEnvelope(second, [400, 409], 'Duplicate branch code');
    });

    it('rejects overlapping Fiscal Year date ranges for the same company', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const baseYear = 2110 + Math.floor(Math.random() * 40);
      const first = await client.post('/org/fiscal-years', {
        companyId: client.getContext().companyId,
        name: `FY-${baseYear}`,
        startDate: `${baseYear}-01-01`,
        endDate: `${baseYear}-12-31`,
      });
      assertStatus(first, [200, 201], 'Initial FY');

      const overlap = await client.post('/org/fiscal-years', {
        companyId: client.getContext().companyId,
        name: `FY-${baseYear}-OVL`,
        startDate: `${baseYear}-06-01`,
        endDate: `${baseYear + 1}-05-31`,
      });
      assertErrorEnvelope(overlap, [400, 409], 'Overlapping fiscal year');
    });

    it('rejects creating a branch for a non-existent company UUID', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/org/branches', {
        companyId: crypto.randomUUID(),
        code: runTag('ORPHAN').slice(0, 16),
        nameEn: 'Orphan Branch',
        nameAr: 'فرع يتيم',
      });
      assertErrorEnvelope(res, [400, 403, 404], 'Non-existent company reference');
    });

    it('rejects resolving an open period for dates falling inside a CLOSED fiscal period', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const year = 2160 + Math.floor(Math.random() * 30);
      const fyRes = await client.post('/org/fiscal-years', {
        companyId: client.getContext().companyId,
        name: `FY-${year}`,
        startDate: `${year}-01-01`,
        endDate: `${year}-12-31`,
      });
      assertStatus(fyRes, [200, 201], 'Create FY for closed check');

      const periods = unwrapData<Array<{ id: string; startDate: string }>>(
        await client.get('/org/fiscal-periods'),
      );
      const target = periods.find((p) => String(p.startDate).startsWith(`${year}-01`));
      expect(target).toBeDefined();

      if (target) {
        assertStatus(
          await client.patch(`/org/fiscal-periods/${target.id}/status`, { status: 'CLOSED' }),
          [200, 201],
          'Close period',
        );
        const resolveRes = await client.get(`/org/fiscal-periods/resolve?date=${year}-01-15`);
        assertErrorEnvelope(resolveRes, [400, 404, 409, 422], 'Closed period resolve');
      }
    });

    it('isolates branches strictly between separate companies (cross-company lookup returns empty/403)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const coCode = runTag('CO2').slice(0, 16);
      const coRes = await client.post('/org/companies', {
        code: coCode,
        nameEn: `Isolated ${coCode}`,
        nameAr: `معزولة ${coCode}`,
        baseCurrencyCode: 'SAR',
      });
      assertStatus(coRes, [200, 201], 'Create second company');
      const co2 = unwrapData<{ id: string }>(coRes);

      const branchCode = runTag('BISO').slice(0, 16);
      await client.post('/org/branches', {
        companyId: co2.id,
        code: branchCode,
        nameEn: 'Second Co Branch',
        nameAr: 'فرع الشركة الثانية',
      });

      const primaryBranches = unwrapData<Array<{ code: string }>>(
        await client.get('/org/branches'),
      );
      expect(primaryBranches.some((b) => b.code === branchCode)).toBe(false);
    });
  },
);
