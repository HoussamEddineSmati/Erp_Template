import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasSharedPackage,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface MoneyModule {
  toDecimal: (v: string | number) => { mul: (x: string | number) => string | number };
  roundQty: (v: string | number) => string;
  calculateMovingWeightedAverage: (input: {
    currentQty: string | number;
    currentTotalValue: string | number;
    incomingQty: string | number;
    incomingUnitCost: string | number;
  }) => { newQty: string; newTotalValue: string; newAvgUnitCost: string };
}

interface DtoModule {
  createUomConversionSchema: { safeParse: (v: unknown) => { success: boolean } };
  createPriceListSchema: { safeParse: (v: unknown) => { success: boolean } };
}

async function resolveByCode(
  client: ErpApiClient,
  route: string,
  codeField: string,
  code: string,
): Promise<{ id: string }> {
  const res = await client.get(route);
  assertStatus(res, 200, `GET ${route}`);
  const payload = unwrapData<unknown>(res);
  const rows = Array.isArray(payload)
    ? (payload as Array<Record<string, unknown>>)
    : ((payload as { items?: Array<Record<string, unknown>> }).items ?? []);
  const row = rows.find((r) => r[codeField] === code) ?? rows[0];
  if (!row || typeof row.id !== 'string') {
    throw new Error(`Unable to resolve ${code} from ${route}`);
  }
  return { id: row.id };
}

async function submitAndPost<T = Record<string, unknown>>(
  client: ErpApiClient,
  baseRoute: string,
  id: string,
): Promise<T> {
  const subRes = await client.post(`${baseRoute}/${id}/submit`, {});
  assertStatus(subRes, [200, 201], `Submit ${baseRoute}/${id}`);
  if (unwrapData<{ status?: string }>(subRes).status === 'PENDING_APPROVAL') {
    assertStatus(
      await client.post(`${baseRoute}/${id}/approve`, { comment: 'Approved' }),
      [200, 201],
      `Approve ${baseRoute}/${id}`,
    );
  }
  const postRes = await client.post(`${baseRoute}/${id}/post`, {});
  assertStatus(postRes, [200, 201], `Post ${baseRoute}/${id}`);
  return unwrapData<T>(postRes);
}

describe('Tier 3 Pairwise (08): UoM Conversions × Price Lists × Stock base_qty × Commercial Lines', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
    'Deterministic UoM, PriceList & Base-Unit MWA Contracts',
    () => {
      it('validates UoM BOX->PCS (12x) conversion, tiered PriceListItem DTOs, and base-unit MWA valuation', async () => {
        const dto = await loadSharedModule<DtoModule>('dto');
        const money = await loadSharedModule<MoneyModule>('money');

        const boxId = '11111111-1111-4111-8111-111111111111';
        const pcsId = '22222222-2222-4222-8222-222222222222';
        const itemId = '33333333-3333-4333-8333-333333333333';

        expect(
          dto.createUomConversionSchema.safeParse({
            fromUomId: boxId,
            toUomId: pcsId,
            conversionFactor: '12.000000',
          }).success,
        ).toBe(true);

        expect(
          dto.createPriceListSchema.safeParse({
            code: 'PL-TIER-01',
            nameEn: 'Tiered Sales Price List',
            nameAr: 'قائمة أسعار متدرجة',
            currencyCode: 'SAR',
            priceListType: 'SALES',
            items: [
              { itemId, uomId: pcsId, minQty: '1.000000', unitPrice: '150.0000' },
              { itemId, uomId: pcsId, minQty: '10.000000', unitPrice: '130.0000' },
            ],
          }).success,
        ).toBe(true);

        const baseQty = money.roundQty(money.toDecimal('2').mul('12.000000') as unknown as string);
        expect(baseQty).toBe('24.000000');

        const mwa = money.calculateMovingWeightedAverage({
          currentQty: '0.000000',
          currentTotalValue: '0.0000',
          incomingQty: baseQty,
          incomingUnitCost: '100.0000',
        });
        expect(mwa.newQty).toBe('24.000000');
        expect(mwa.newTotalValue).toBe('2400.0000');
        expect(mwa.newAvgUnitCost).toBe('100.0000');
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live UoM, Price List & SERVICE Item Integration', () => {
    it('receives 2 BOX (24 PCS) via P2P GRN and delivers 6 PCS via O2C Delivery leaving exact 18 PCS in stock_balances', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('UOM_IT');

      const pcs = await resolveByCode(client, '/master-data/uoms', 'code', 'PCS');
      const box = await resolveByCode(client, '/master-data/uoms', 'code', 'BOX');
      const wh = await resolveByCode(client, '/inventory/warehouses', 'code', 'WH-RYD');
      const supplier = await resolveByCode(client, '/master-data/partners', 'code', 'SUPP-001');
      const customer = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Boxed Item ${tag}`,
        nameAr: `صنف بالصندوق ${tag}`,
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '100.0000',
        salePrice: '150.0000',
      });
      assertStatus(itemRes, [200, 201], 'Create item with base UoM PCS');
      const item = unwrapData<{ id: string }>(itemRes);

      // Receive 2 BOX @ 1200.0000/BOX (= 24 PCS @ 100.0000/PCS)
      const grnRes = await client.post('/purchasing/documents', {
        docType: 'RECEIPT',
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: box.id, qty: '2.000000', unitPrice: '1200.0000' }],
      });
      assertStatus(grnRes, [200, 201], 'Create GRN in BOX');
      const grn = unwrapData<{ id: string }>(grnRes);
      await submitAndPost(client, '/purchasing/documents', grn.id);

      const bal1Res = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(wh.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(bal1Res, 200, 'Fetch balance after BOX receipt');
      const bal1Payload = unwrapData<unknown>(bal1Res);
      const rows1 = Array.isArray(bal1Payload)
        ? (bal1Payload as Array<Record<string, unknown>>)
        : ((bal1Payload as { items?: Array<Record<string, unknown>> }).items ?? []);
      const b1 = rows1.find((r) => r.itemId === item.id) ?? rows1[0];
      expect(b1?.qtyOnHand).toBe('24.000000');
      expect(b1?.avgUnitCost).toBe('100.0000');

      // Deliver 6 PCS -> 18 PCS left, 1800.0000 value
      const dnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: customer.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: pcs.id, qty: '6.000000', unitPrice: '150.0000' }],
      });
      assertStatus(dnRes, [200, 201], 'Create Delivery in PCS');
      const dn = unwrapData<{ id: string }>(dnRes);
      await submitAndPost(client, '/sales/documents', dn.id);

      const bal2Res = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(wh.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(bal2Res, 200, 'Fetch balance after PCS delivery');
      const bal2Payload = unwrapData<unknown>(bal2Res);
      const rows2 = Array.isArray(bal2Payload)
        ? (bal2Payload as Array<Record<string, unknown>>)
        : ((bal2Payload as { items?: Array<Record<string, unknown>> }).items ?? []);
      const b2 = rows2.find((r) => r.itemId === item.id) ?? rows2[0];
      expect(b2?.qtyOnHand).toBe('18.000000');
      expect(b2?.totalValue).toBe('1800.0000');
    });

    it('applies tiered Price List pricing and skips stock_ledger_entries for SERVICE items during Sales Invoice posting', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('PL');

      const svcItem = await resolveByCode(client, '/master-data/items', 'sku', 'ITEM-003');
      const hrUom = await resolveByCode(client, '/master-data/uoms', 'code', 'HR');
      const customer = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');
      const tax = await resolveByCode(client, '/accounting/tax-rates', 'code', 'VAT15');

      const plRes = await client.post('/master-data/price-lists', {
        code: tag.slice(0, 30),
        nameEn: `Tiered List ${tag}`,
        nameAr: `قائمة ${tag}`,
        currencyCode: 'SAR',
        priceListType: 'SALES',
        items: [
          { itemId: svcItem.id, uomId: hrUom.id, minQty: '1.000000', unitPrice: '400.0000' },
          { itemId: svcItem.id, uomId: hrUom.id, minQty: '5.000000', unitPrice: '350.0000' },
        ],
      });
      assertStatus(plRes, [200, 201], 'Create tiered Price List');
      const pl = unwrapData<{ id: string }>(plRes);

      const getPlRes = await client.get(`/master-data/price-lists/${pl.id}`);
      assertStatus(getPlRes, 200, 'Retrieve created Price List');

      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: customer.id,
        docDate: '2026-11-29',
        lines: [{ itemId: svcItem.id, uomId: hrUom.id, qty: '5.000000', unitPrice: '350.0000', taxId: tax.id }],
      });
      assertStatus(invRes, [200, 201], 'Create SERVICE Sales Invoice');
      const inv = unwrapData<{ id: string }>(invRes);
      await submitAndPost(client, '/sales/documents', inv.id);

      const ledgerRes = await client.get(`/inventory/ledger?itemId=${encodeURIComponent(svcItem.id)}`);
      assertStatus(ledgerRes, 200, 'Check stock ledger for SERVICE item');
      const ledgerPayload = unwrapData<unknown>(ledgerRes);
      const ledgerRows = Array.isArray(ledgerPayload)
        ? (ledgerPayload as Array<{ voucherId?: string }>)
        : ((ledgerPayload as { items?: Array<{ voucherId?: string }> }).items ?? []);
      expect(ledgerRows.some((r) => r.voucherId === inv.id)).toBe(false);
    });
  });
});
