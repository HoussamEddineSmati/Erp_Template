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
  loadDatabaseModule,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import { readTextRel } from '../helpers/workspace-inspector.js';
import {
  createStockItem,
  extractArray,
  fetchStockBalance,
  resolveAccountByCode,
  resolveSeededContext,
  submitApprovePostDoc,
} from './_scenario-helpers.js';

interface DtoModule {
  updateFiscalPeriodStatusSchema: { safeParse: (v: unknown) => { success: boolean } };
  stockAdjustmentSchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S11: Negative-Stock & Closed-Fiscal-Period Boundary Rejection + Recovery', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S11 Boundary DTO & Seed Safety Defaults',
    () => {
      it('validates fiscal period status & non-zero stockAdjustment DTOs and confirms seeded allowNegativeStock=false', async () => {
        const dto = await loadSharedModule<DtoModule>('dto');
        await loadDatabaseModule('seed');

        for (const status of ['OPEN', 'CLOSED', 'LOCKED']) {
          expect(dto.updateFiscalPeriodStatusSchema.safeParse({ status }).success).toBe(true);
        }
        expect(dto.updateFiscalPeriodStatusSchema.safeParse({ status: 'DELETED' }).success).toBe(false);

        const whId = '11111111-1111-4111-8111-111111111111';
        const itemId = '22222222-2222-4222-8222-222222222222';
        expect(
          dto.stockAdjustmentSchema.safeParse({
            warehouseId: whId,
            postingDate: '2026-11-29',
            reason: 'Zero delta invalid',
            lines: [{ itemId, qtyDelta: '0.000000' }],
          }).success,
        ).toBe(false);

        const seedSource = readTextRel('packages/database/src/seed.ts');
        expect(seedSource).toContain('allowNegativeStock: false');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S11 Negative Stock & Closed Period Recovery', () => {
    it('rejects negative-stock Delivery atomically and recovers after adjustment, then rejects CLOSED period posting with zero sequence gap after reopen', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S11');

      const item = await createStockItem(client, ctx, tag, {
        standardCost: '100.0000',
        allowNegativeStock: false,
      });

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: ctx.whRydId,
          postingDate: '2026-11-29',
          reason: `Seed 3 units ${tag}`,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qtyDelta: '3.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
        'Adjust +3 PCS',
      );

      // Negative-stock boundary: attempt 4 PCS when 3 on hand
      const failDnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '150.0000' }],
      });
      if (failDnRes.ok) {
        const failDn = unwrapData<{ id: string }>(failDnRes);
        const subFail = await client.post(`/sales/documents/${failDn.id}/submit`, {});
        assertStatus(subFail, [200, 201], 'Submit negative-stock DN before post');
        if (unwrapData<{ status?: string }>(subFail).status === 'PENDING_APPROVAL') {
          assertStatus(
            await client.post(`/sales/documents/${failDn.id}/approve`, {
              comment: 'Approve negative-stock DN before post check',
            }),
            [200, 201],
            'Approve negative-stock DN before post',
          );
        }
        const failPost = await client.post(`/sales/documents/${failDn.id}/post`, {});
        assertErrorEnvelope(failPost, [400, 409, 422], 'Reject negative-stock DN post');
      } else {
        assertErrorEnvelope(failDnRes, [400, 409, 422], 'Reject negative-stock DN create');
      }
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('3.000000');

      // Recovery: adjust +2 -> 5 on hand, deliver 4 -> 1 remaining
      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: ctx.whRydId,
          postingDate: '2026-11-29',
          reason: `Top up +2 ${tag}`,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qtyDelta: '2.000000', unitCost: '100.0000' }],
        }),
        [200, 201],
        'Adjust +2 PCS',
      );
      const okDnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '150.0000' }],
      });
      assertStatus(okDnRes, [200, 201], 'Create recovery Delivery 4 PCS');
      await submitApprovePostDoc(client, '/sales/documents', unwrapData<{ id: string }>(okDnRes).id);
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('1.000000');

      // Closed fiscal period boundary + recovery (zero JE sequence gap)
      // Pick a year in the allowed /sequences range [2000..2100] (we use [2030..2100])
      // that has neither an overlapping fiscal year nor an existing JE sequence for the
      // branch. Candidates are tried in random order and a 409 (e.g. a parallel test file
      // grabbed the same year) simply moves on to the next candidate, so the test never
      // depends on how many far-future years other tests have consumed.
      const MIN_YEAR = 2030;
      const MAX_YEAR = 2100;
      const fyListRes = await client.get('/org/fiscal-years');
      assertStatus(fyListRes, 200, 'List fiscal years');
      const usedYears = new Set<number>();
      for (const fy of extractArray<{ code?: string; startDate?: string; endDate?: string }>(fyListRes)) {
        const startYear = Number(fy.startDate?.slice(0, 4));
        const endYear = Number(fy.endDate?.slice(0, 4));
        if (Number.isInteger(startYear) && Number.isInteger(endYear) && endYear >= startYear) {
          for (let y = startYear; y <= endYear; y += 1) usedYears.add(y);
        }
        const codeYear = Number(fy.code?.match(/(?<!\d)(\d{4})(?!\d)/)?.[1]);
        if (Number.isInteger(codeYear)) usedYears.add(codeYear);
      }
      const seqListRes = await client.get(`/sequences?branchId=${encodeURIComponent(ctx.branchRydId)}`);
      assertStatus(seqListRes, 200, 'List sequences');
      for (const seq of extractArray<{ docType?: string; fiscalYear?: number | string }>(seqListRes)) {
        if (seq.docType === 'JE' && Number.isInteger(Number(seq.fiscalYear))) {
          usedYears.add(Number(seq.fiscalYear));
        }
      }
      const candidates: number[] = [];
      for (let y = MIN_YEAR; y <= MAX_YEAR; y += 1) {
        if (!usedYears.has(y)) candidates.push(y);
      }
      for (let i = candidates.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
      }
      expect(
        candidates.length,
        `No free fiscal year left in [${MIN_YEAR}, ${MAX_YEAR}] for S11 (all consumed by earlier runs/tests)`,
      ).toBeGreaterThan(0);

      let testYear = 0;
      let fy: { id: string } | undefined;
      for (const candidate of candidates.slice(0, 10)) {
        const fyRes = await client.post('/org/fiscal-years', {
          code: `FY${candidate}-${tag.slice(-4)}`,
          nameEn: `Test Year ${candidate}`,
          nameAr: `سنة ${candidate}`,
          startDate: `${candidate}-01-01`,
          endDate: `${candidate}-12-31`,
          autoGenerateMonthlyPeriods: true,
        });
        if (fyRes.status === 409) {
          continue;
        }
        assertStatus(fyRes, [200, 201], 'Create isolated test fiscal year');
        testYear = candidate;
        fy = unwrapData<{ id: string }>(fyRes);
        break;
      }
      if (!fy) {
        throw new Error('Could not create an isolated S11 fiscal year after 10 candidate attempts (all 409)');
      }

      const periodsRes = await client.get(`/org/fiscal-periods?fiscalYearId=${encodeURIComponent(fy.id)}`);
      assertStatus(periodsRes, 200, 'List periods');
      const periods = extractArray<{ id: string; periodNumber?: number }>(periodsRes);
      const janPeriod = periods.find((p) => p.periodNumber === 1) ?? periods[0];
      expect(janPeriod).toBeDefined();

      // Configure JE sequence for testYear to verify zero-gap rollback
      // createFiscalYear provisions sequences itself, so 409 ("already exists") is valid here.
      assertStatus(
        await client.post('/sequences', {
          companyId: ctx.companyId,
          branchId: ctx.branchRydId,
          docType: 'JE',
          fiscalYear: testYear,
          prefix: 'JE',
          padding: 5,
        }),
        [200, 201, 409],
        `Configure JE sequence for fiscal year ${testYear}`,
      );
      const jeSeqListRes = await client.get(`/sequences?branchId=${encodeURIComponent(ctx.branchRydId)}`);
      assertStatus(jeSeqListRes, 200, 'List sequences after configuring JE sequence');
      expect(
        extractArray<{ docType?: string; fiscalYear?: number | string }>(jeSeqListRes).some(
          (seq) => seq.docType === 'JE' && Number(seq.fiscalYear) === testYear,
        ),
      ).toBe(true);

      const expAcc = await resolveAccountByCode(client, '5210');
      const bankAcc = await resolveAccountByCode(client, '1112');

      // Baseline entry #1 in OPEN period
      const baselineRes = await client.post('/accounting/journals', {
        postingDate: `${testYear}-01-10`,
        memo: `Baseline open ${tag}`,
        lines: [
          { accountId: expAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '10.0000', credit: '0.0000' },
          { accountId: bankAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '10.0000' },
        ],
      });
      assertStatus(baselineRes, [200, 201], 'Baseline journal in test year');
      const baseline = unwrapData<{ entryNumber?: string }>(baselineRes);

      // Close period -> fail posting -> reopen -> post and check gapless sequence
      assertStatus(
        await client.patch(`/org/fiscal-periods/${janPeriod!.id}/status`, { status: 'CLOSED' }),
        [200, 201],
        'Close January period',
      );
      const closedAttempt = await client.post('/accounting/journals', {
        postingDate: `${testYear}-01-15`,
        memo: `Closed attempt ${tag}`,
        lines: [
          { accountId: expAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '20.0000', credit: '0.0000' },
          { accountId: bankAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '20.0000' },
        ],
      });
      assertErrorEnvelope(closedAttempt, [400, 409, 422], 'Reject posting to CLOSED period');

      assertStatus(
        await client.patch(`/org/fiscal-periods/${janPeriod!.id}/status`, { status: 'OPEN' }),
        [200, 201],
        'Reopen January period',
      );
      const recoveredRes = await client.post('/accounting/journals', {
        postingDate: `${testYear}-01-15`,
        memo: `Recovered open ${tag}`,
        lines: [
          { accountId: expAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '20.0000', credit: '0.0000' },
          { accountId: bankAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '20.0000' },
        ],
      });
      assertStatus(recoveredRes, [200, 201], 'Post recovered journal after reopening period');
      const recovered = unwrapData<{ entryNumber?: string }>(recoveredRes);
      expect(baseline.entryNumber).toBeTruthy();
      expect(recovered.entryNumber).toBeTruthy();
      const baseSeq = Number(baseline.entryNumber!.split('-').pop());
      const recSeq = Number(recovered.entryNumber!.split('-').pop());
      expect(Number.isFinite(baseSeq)).toBe(true);
      expect(recSeq).toBe(baseSeq + 1);
    });
  });
});
