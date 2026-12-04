import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasDatabasePackage,
  hasSharedPackage,
  loadDatabaseModule,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface MoneyModule {
  convertCurrency: (input: { amount: string | number; exchangeRate: string | number }) => string;
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => { totalDebit: string; totalCredit: string; difference: string; isBalanced: boolean };
}

interface DtoModule {
  createExchangeRateSchema: { safeParse: (v: unknown) => { success: boolean } };
  createJournalEntrySchema: { safeParse: (v: unknown) => { success: boolean } };
}

interface SeedModule {
  seedUuid: (groupHex: string, seq: number) => string;
}

describe('Tier 3 Pairwise (07): Fiscal Calendar × Multi-Currency FX × Accounting PostingEngine & Trial Balance', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
    'Deterministic Multi-Currency FX & Journal Balance Contracts',
    () => {
      it('validates multi-currency USD/EUR FX conversion at 6dp, exchange rate DTO constraints, and balanced base-currency journal lines', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        const dto = await loadSharedModule<DtoModule>('dto');

        expect(
          dto.createExchangeRateSchema.safeParse({
            fromCurrency: 'USD',
            toCurrency: 'SAR',
            rate: '3.750000',
            effectiveDate: '2026-11-29',
          }).success,
        ).toBe(true);
        expect(
          dto.createExchangeRateSchema.safeParse({
            fromCurrency: 'SAR',
            toCurrency: 'SAR',
            rate: '1.000000',
            effectiveDate: '2026-11-29',
          }).success,
        ).toBe(false);

        const accBank = '11111111-1111-4111-8111-111111111111';
        const accRev = '22222222-2222-4222-8222-222222222222';
        const jeValid = dto.createJournalEntrySchema.safeParse({
          postingDate: '2026-11-29',
          memo: 'USD FX Receipt',
          lines: [
            {
              accountId: accBank,
              currencyCode: 'USD',
              exchangeRate: '3.750000',
              debit: '100.0000',
              credit: '0.0000',
            },
            {
              accountId: accRev,
              currencyCode: 'USD',
              exchangeRate: '3.750000',
              debit: '0.0000',
              credit: '100.0000',
            },
          ],
        });
        expect(jeValid.success).toBe(true);

        const baseUsd = money.convertCurrency({ amount: '100.0000', exchangeRate: '3.750000' });
        const baseEur = money.convertCurrency({ amount: '200.0000', exchangeRate: '4.050000' });
        expect(baseUsd).toBe('375.0000');
        expect(baseEur).toBe('810.0000');

        const balanced = money.assertBalanced([
          { baseDebit: baseUsd, baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: baseUsd },
        ]);
        expect(balanced.isBalanced).toBe(true);
        expect(balanced.difference).toBe('0.0000');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi() || !hasDatabasePackage())(
    'Live Fiscal Period Enforcement, Multi-Currency Posting & GL Control Account Rules',
    () => {
      it('blocks posting into CLOSED fiscal period while reconciling multi-currency USD journal posting in Trial Balance & GL', async () => {
        const seed = await loadDatabaseModule<SeedModule>('seed');
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login',
        );
        const tag = runTag('FXGL');

        // Find an unused year in 2070..2099 so repeated runs never collide
        const fyListRes = await client.get('/org/fiscal-years');
        assertStatus(fyListRes, 200, 'List fiscal years');
        const existingFys = unwrapData<Array<{ code?: string; startDate?: string }>>(fyListRes);
        let testYear = 2096;
        for (let y = 2096; y >= 2040; y--) {
          const used = existingFys.some(
            (fy) => fy.code?.includes(String(y)) || fy.startDate?.startsWith(`${y}-`),
          );
          if (!used) {
            testYear = y;
            break;
          }
        }

        const fyRes = await client.post('/org/fiscal-years', {
          code: `FY${testYear}-${tag.slice(-4)}`,
          nameEn: `Test Fiscal Year ${testYear}`,
          nameAr: `سنة اختبار ${testYear}`,
          startDate: `${testYear}-01-01`,
          endDate: `${testYear}-12-31`,
          autoGenerateMonthlyPeriods: true,
        });
        assertStatus(fyRes, [200, 201], 'Create isolated test fiscal year');
        const fy = unwrapData<{ id: string }>(fyRes);

        const periodsRes = await client.get(`/org/fiscal-periods?fiscalYearId=${encodeURIComponent(fy.id)}`);
        assertStatus(periodsRes, 200, 'List test fiscal periods');
        const periods = unwrapData<Array<{ id: string; periodNumber?: number; startDate?: string }>>(periodsRes);
        const janPeriod =
          periods.find((p) => p.periodNumber === 1 || p.startDate?.startsWith(`${testYear}-01`)) ??
          periods[0];
        expect(janPeriod).toBeDefined();

        assertStatus(
          await client.patch(`/org/fiscal-periods/${janPeriod!.id}/status`, { status: 'CLOSED' }),
          [200, 201],
          'Close test January fiscal period',
        );

        const bankAccId = seed.seedUuid('10000006', 5); // 1112
        const adminExpId = seed.seedUuid('10000006', 27); // 5210

        const closedPostRes = await client.post('/accounting/journals', {
          postingDate: `${testYear}-01-15`,
          memo: `Closed period attempt ${tag}`,
          lines: [
            { accountId: adminExpId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '50.0000', credit: '0.0000' },
            { accountId: bankAccId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '50.0000' },
          ],
        });
        assertErrorEnvelope(closedPostRes, [400, 409, 422], 'Reject posting into CLOSED fiscal period');

        // Post balanced USD journal in open 2026-11
        const fxJeRes = await client.post('/accounting/journals', {
          postingDate: '2026-11-29',
          memo: `USD FX journal ${tag}`,
          lines: [
            { accountId: adminExpId, currencyCode: 'USD', exchangeRate: '3.750000', debit: '100.0000', credit: '0.0000' },
            { accountId: bankAccId, currencyCode: 'USD', exchangeRate: '3.750000', debit: '0.0000', credit: '100.0000' },
          ],
        });
        assertStatus(fxJeRes, [200, 201], 'Post USD journal in open 2026-11');

        const tbRes = await client.get('/accounting/reports/trial-balance?from=2026-11-01&to=2026-11-30');
        assertStatus(tbRes, 200, 'Query Trial Balance');
        const tb = unwrapData<{
          totalDebit?: string;
          totalCredit?: string;
          rows?: Array<Record<string, unknown>>;
          accounts?: Array<Record<string, unknown>>;
        }>(tbRes);
        expect(tb.totalDebit).toBeDefined();
        expect(tb.totalCredit).toBeDefined();
        expect(tb.totalDebit).toBe(tb.totalCredit);
        const tbRows = tb.rows ?? tb.accounts ?? [];
        expect(tbRows.length).toBeGreaterThan(0);

        const glRes = await client.get(
          `/accounting/reports/general-ledger?accountId=${encodeURIComponent(adminExpId)}&from=2026-11-29&to=2026-11-29`,
        );
        assertStatus(glRes, 200, 'Query General Ledger');
        expect(glRes.rawText).toContain('375.0000');
      });

      it('rejects PostingEngine journal lines missing partnerId on control accounts (1120/2110) or targeting group accounts (1100)', async () => {
        const seed = await loadDatabaseModule<SeedModule>('seed');
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login',
        );

        const arAccId = seed.seedUuid('10000006', 6); // 1120 requiresPartner: true
        const groupAccId = seed.seedUuid('10000006', 2); // 1100 isGroup: true
        const revAccId = seed.seedUuid('10000006', 20); // 4110

        const missingPartnerRes = await client.post('/accounting/journals', {
          postingDate: '2026-11-29',
          memo: 'Missing partner on 1120 AR',
          lines: [
            { accountId: arAccId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '100.0000', credit: '0.0000' },
            { accountId: revAccId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '100.0000' },
          ],
        });
        assertErrorEnvelope(missingPartnerRes, [400, 422], 'Reject 1120 AR line without partnerId');

        const groupAccRes = await client.post('/accounting/journals', {
          postingDate: '2026-11-29',
          memo: 'Target group account 1100',
          lines: [
            { accountId: groupAccId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '100.0000', credit: '0.0000' },
            { accountId: revAccId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '100.0000' },
          ],
        });
        assertErrorEnvelope(groupAccRes, [400, 422], 'Reject posting to group account 1100');
      });
    },
  );
});
