import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

async function pickAvailableYear(client: ErpApiClient, startFrom = 2040): Promise<number> {
  const res = await client.get('/org/fiscal-years');
  const existing = res.ok
    ? unwrapData<Array<{ startDate?: string; endDate?: string }>>(res)
    : [];
  const usedYears = new Set<number>();
  for (const fy of existing) {
    const startYear = Number(String(fy.startDate ?? '').slice(0, 4));
    const endYear = Number(String(fy.endDate ?? '').slice(0, 4));
    if (Number.isFinite(startYear) && Number.isFinite(endYear) && startYear > 1900 && endYear >= startYear) {
      for (let y = startYear; y <= endYear; y += 1) {
        usedYears.add(y);
      }
    }
  }
  for (let y = startFrom; y < 2999; y += 1) {
    if (!usedYears.has(y)) {
      return y;
    }
  }
  throw new Error('No available non-overlapping fiscal year found');
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F9): modules/core/org Multi-Company, Multi-Branch & Fiscal Periods — Happy Path',
  () => {
    it('lists seeded companies and creates a new company with SAR base currency and EN/AR names', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const code = runTag('CO').slice(0, 16);
      const createRes = await client.post('/org/companies', {
        code,
        nameEn: `Test Co ${code}`,
        nameAr: `شركة اختبار ${code}`,
        baseCurrencyCode: 'SAR',
      });
      assertStatus(createRes, [200, 201], 'POST /org/companies');

      const listRes = await client.get('/org/companies');
      assertStatus(listRes, 200, 'GET /org/companies');
      const companies = unwrapData<Array<{ code: string }>>(listRes);
      expect(companies.some((c) => c.code === code)).toBe(true);
    });

    it('creates and lists Branches under an active Company', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const branchCode = runTag('BR').slice(0, 16);
      const createRes = await client.post('/org/branches', {
        companyId: client.getContext().companyId,
        code: branchCode,
        nameEn: `Branch ${branchCode}`,
        nameAr: `فرع ${branchCode}`,
      });
      assertStatus(createRes, [200, 201], 'POST /org/branches');

      const listRes = await client.get('/org/branches');
      assertStatus(listRes, 200, 'GET /org/branches');
      const branches = unwrapData<Array<{ code: string }>>(listRes);
      expect(branches.some((b) => b.code === branchCode)).toBe(true);
    });

    it('creates a Fiscal Year with Fiscal Periods for the tenant company', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const yearNum = await pickAvailableYear(client, 2040);
      const fyRes = await client.post('/org/fiscal-years', {
        companyId: client.getContext().companyId,
        name: `FY-${yearNum}`,
        startDate: `${yearNum}-01-01`,
        endDate: `${yearNum}-12-31`,
      });
      assertStatus(fyRes, [200, 201], 'POST /org/fiscal-years');
    });

    it('lists Fiscal Periods and resolves an OPEN period for posting dates', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const periodsRes = await client.get('/org/fiscal-periods');
      assertStatus(periodsRes, 200, 'GET /org/fiscal-periods');
      const periods = unwrapData<Array<{ status: string }>>(periodsRes);
      expect(Array.isArray(periods)).toBe(true);
      expect(periods.some((p) => p.status === 'OPEN')).toBe(true);
    });

    it('supports closing and reopening a Fiscal Period cleanly', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const yearNum = await pickAvailableYear(client, 2140);
      const fyRes = await client.post('/org/fiscal-years', {
        companyId: client.getContext().companyId,
        name: `FY-${yearNum}`,
        startDate: `${yearNum}-01-01`,
        endDate: `${yearNum}-12-31`,
      });
      assertStatus(fyRes, [200, 201], 'Create FY for close/reopen');

      const periodsRes = await client.get('/org/fiscal-periods');
      assertStatus(periodsRes, 200, 'List fiscal periods');
      const periods = unwrapData<Array<{ id: string; startDate: string; status: string }>>(periodsRes);
      const target = periods.find((p) => String(p.startDate).startsWith(String(yearNum)));
      expect(target).toBeDefined();

      if (target) {
        const closeRes = await client.patch(`/org/fiscal-periods/${target.id}/status`, {
          status: 'CLOSED',
        });
        assertStatus(closeRes, [200, 201], 'Close fiscal period');
        const reopenRes = await client.patch(`/org/fiscal-periods/${target.id}/status`, {
          status: 'OPEN',
        });
        assertStatus(reopenRes, [200, 201], 'Reopen fiscal period');
      }
    });
  },
);
