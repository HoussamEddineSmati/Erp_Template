import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  createAndPostGrn,
  createStockItem,
  fetchStockBalance,
  resolveSeededContext,
  submitApprovePostDoc,
} from './_scenario-helpers.js';

interface MoneyModule {
  roundMoney: (v: string | number) => string;
  roundQty: (v: string | number) => string;
  subMoney: (a: string | number, b: string | number) => string;
  mulMoney: (a: string | number, b: string | number) => string;
  calculateMovingWeightedAverage: (input: {
    currentQty: string | number;
    currentTotalValue: string | number;
    incomingQty: string | number;
    incomingUnitCost: string | number;
  }) => { newQty: string; newTotalValue: string; newAvgUnitCost: string };
}

describe('Tier 4 Scenario S06: Moving Weighted Average (MWA) Cost Progression Across GRNs & Deliveries', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S06 5-Step MWA Mathematical Progression',
    () => {
      it('verifies 5-step MWA progression (+10@100 -> +10@140 -> -5@120 -> +5@160 -> -20@130 = 0)', async () => {
        const money = await loadSharedModule<MoneyModule>('money');

        const s1 = money.calculateMovingWeightedAverage({
          currentQty: '0',
          currentTotalValue: '0',
          incomingQty: '10',
          incomingUnitCost: '100',
        });
        expect(s1).toEqual({ newQty: '10.000000', newTotalValue: '1000.0000', newAvgUnitCost: '100.0000' });

        const s2 = money.calculateMovingWeightedAverage({
          currentQty: s1.newQty,
          currentTotalValue: s1.newTotalValue,
          incomingQty: '10',
          incomingUnitCost: '140',
        });
        expect(s2).toEqual({ newQty: '20.000000', newTotalValue: '2400.0000', newAvgUnitCost: '120.0000' });

        // Issue 1: -5 @ 120.0000 -> 15 qty, 1800.0000 val, 120.0000 avg
        const issue1Val = money.mulMoney('5', s2.newAvgUnitCost);
        expect(issue1Val).toBe('600.0000');
        const qtyAfterIssue1 = money.roundQty('15');
        const valAfterIssue1 = money.subMoney(s2.newTotalValue, issue1Val);
        expect(valAfterIssue1).toBe('1800.0000');

        const s4 = money.calculateMovingWeightedAverage({
          currentQty: qtyAfterIssue1,
          currentTotalValue: valAfterIssue1,
          incomingQty: '5',
          incomingUnitCost: '160',
        });
        expect(s4).toEqual({ newQty: '20.000000', newTotalValue: '2600.0000', newAvgUnitCost: '130.0000' });

        // Issue 2: -20 @ 130.0000 -> 0 qty, 0.0000 val
        const issue2Val = money.mulMoney('20', s4.newAvgUnitCost);
        expect(issue2Val).toBe('2600.0000');
        expect(money.subMoney(s4.newTotalValue, issue2Val)).toBe('0.0000');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S06 MWA Progression Across GRNs & Deliveries', () => {
    it('executes 5-step GRN/Delivery MWA chain verifying stock_balances avgUnitCost, totalValue, and COGS journals', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S06');
      const item = await createStockItem(client, ctx, tag, {
        standardCost: '100.0000',
        salePrice: '200.0000',
      });

      // Step 1: GRN #1 (+10 @ 100)
      await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '100.0000' }],
      });
      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '10.000000',
        avgUnitCost: '100.0000',
        totalValue: '1000.0000',
      });

      // Step 2: GRN #2 (+10 @ 140)
      await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '140.0000' }],
      });
      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '20.000000',
        avgUnitCost: '120.0000',
        totalValue: '2400.0000',
      });

      // Step 3: Delivery #1 (-5 @ 120 = 600 COGS)
      const dn1Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '5.000000', unitPrice: '200.0000' }],
      });
      assertStatus(dn1Res, [200, 201], 'Create Delivery #1');
      const dn1 = await submitApprovePostDoc(client, '/sales/documents', unwrapData<{ id: string }>(dn1Res).id);
      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '15.000000',
        avgUnitCost: '120.0000',
        totalValue: '1800.0000',
      });
      if (dn1.journalEntryId) {
        const je1 = await client.get(`/accounting/journals/${String(dn1.journalEntryId)}`);
        assertStatus(je1, 200, 'Check COGS journal #1');
        expect(je1.rawText).toContain('600.0000');
      }

      // Step 4: GRN #3 (+5 @ 160 -> avg 130)
      await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '5.000000', unitPrice: '160.0000' }],
      });
      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '20.000000',
        avgUnitCost: '130.0000',
        totalValue: '2600.0000',
      });

      // Step 5: Delivery #2 (-20 @ 130 = 2600 COGS)
      const dn2Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '20.000000', unitPrice: '200.0000' }],
      });
      assertStatus(dn2Res, [200, 201], 'Create Delivery #2');
      const dn2 = await submitApprovePostDoc(client, '/sales/documents', unwrapData<{ id: string }>(dn2Res).id);
      const finalBal = await fetchStockBalance(client, ctx.whRydId, item.id);
      expect(finalBal.qtyOnHand).toBe('0.000000');
      expect(finalBal.totalValue).toBe('0.0000');
      if (dn2.journalEntryId) {
        const je2 = await client.get(`/accounting/journals/${String(dn2.journalEntryId)}`);
        assertStatus(je2, 200, 'Check COGS journal #2');
        expect(je2.rawText).toContain('2600.0000');
      }
    });
  });
});
