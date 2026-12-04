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
  toDecimal: (v: string | number) => {
    mul: (x: string | number) => string | number;
    div: (x: string | number) => string | number;
  };
  roundQty: (v: string | number) => string;
  roundMoney: (v: string | number) => string;
}

interface DtoModule {
  createUomConversionSchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S09: UoM Box-to-Piece Conversion Across Purchasing, Stock base_qty & Sales', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S09 UoM Conversion Factor & Base Qty Math',
    () => {
      it('verifies 2 BOX * 12 = 24.000000 PCS, unit cost 100.0000/PCS, and createUomConversionSchema positive factor rule', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        const dto = await loadSharedModule<DtoModule>('dto');

        const baseQty = money.roundQty(money.toDecimal('2').mul('12.000000') as unknown as string);
        expect(baseQty).toBe('24.000000');

        const unitCost = money.roundMoney(money.toDecimal('1200.0000').div('12.000000') as unknown as string);
        expect(unitCost).toBe('100.0000');

        const remQty = money.roundQty('24.000000');
        expect(remQty).toBe('24.000000');

        const fromId = '11111111-1111-4111-8111-111111111111';
        const toId = '22222222-2222-4222-8222-222222222222';
        expect(
          dto.createUomConversionSchema.safeParse({
            fromUomId: fromId,
            toUomId: toId,
            conversionFactor: '12.000000',
          }).success,
        ).toBe(true);
        expect(
          dto.createUomConversionSchema.safeParse({
            fromUomId: fromId,
            toUomId: toId,
            conversionFactor: '0.000000',
          }).success,
        ).toBe(false);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S09 BOX Purchase -> PCS & BOX Sales Deliveries', () => {
    it('receives 2 BOX (24 PCS @ 100.0000), delivers 7 PCS then 1 BOX (12 PCS), leaving 5.000000 PCS (500.0000)', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S09');

      const item = await createStockItem(client, ctx, tag, {
        baseUomId: ctx.uomPcsId,
        standardCost: '100.0000',
        salePrice: '150.0000',
      });

      const grn = await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomBoxId, qty: '2.000000', unitPrice: '1200.0000' }],
      });
      const grnLines = (grn.lines ?? []) as Array<{ qty?: string; baseQty?: string }>;
      if (grnLines[0]) {
        expect(grnLines[0].qty).toBe('2.000000');
        expect(grnLines[0].baseQty).toBe('24.000000');
      }

      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '24.000000',
        avgUnitCost: '100.0000',
        totalValue: '2400.0000',
      });

      // Deliver 7 PCS -> 17 PCS remaining, 700.0000 COGS
      const dn1Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '7.000000', unitPrice: '150.0000' }],
      });
      assertStatus(dn1Res, [200, 201], 'Create Delivery 7 PCS');
      const dn1 = await submitApprovePostDoc(client, '/sales/documents', unwrapData<{ id: string }>(dn1Res).id);
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('17.000000');
      if (dn1.journalEntryId) {
        const je1 = await client.get(`/accounting/journals/${String(dn1.journalEntryId)}`);
        assertStatus(je1, 200, 'Verify 700.0000 COGS journal');
        expect(je1.rawText).toContain('700.0000');
      }

      // Deliver 1 BOX (12 PCS) -> 5 PCS remaining (500.0000), 1200.0000 COGS
      const dn2Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomBoxId, qty: '1.000000', unitPrice: '1800.0000' }],
      });
      assertStatus(dn2Res, [200, 201], 'Create Delivery 1 BOX');
      const dn2 = await submitApprovePostDoc(client, '/sales/documents', unwrapData<{ id: string }>(dn2Res).id);
      expect(await fetchStockBalance(client, ctx.whRydId, item.id)).toEqual({
        qtyOnHand: '5.000000',
        avgUnitCost: '100.0000',
        totalValue: '500.0000',
      });
      if (dn2.journalEntryId) {
        const je2 = await client.get(`/accounting/journals/${String(dn2.journalEntryId)}`);
        assertStatus(je2, 200, 'Verify 1200.0000 COGS journal');
        expect(je2.rawText).toContain('1200.0000');
      }
    });
  });
});
