import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasSharedPackage,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import {
  FIXTURE_MONEY_CASES,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';

interface SafeParseSchema {
  safeParse: (input: unknown) => { success: boolean };
}

interface MoneyModule {
  calculateMovingWeightedAverage: (input: {
    currentQty: string | number;
    currentTotalValue: string | number;
    incomingQty: string | number;
    incomingUnitCost: string | number;
  }) => {
    newQty: string;
    newTotalValue: string;
    newAvgUnitCost: string;
  };
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => { isBalanced: boolean; totalDebit: string; totalCredit: string };
}

interface DtoModule {
  createPurchaseDocumentSchema: SafeParseSchema;
  createPaymentEntrySchema: SafeParseSchema;
}

async function resolveFirstId(
  client: ErpApiClient,
  routes: string | string[],
  codeField: string,
  preferredCode: string,
): Promise<{ id: string }> {
  const candidates = Array.isArray(routes) ? routes : [routes];
  for (const route of candidates) {
    const res = await client.get(route);
    if (res.status === 404) {
      continue;
    }
    assertStatus(res, 200, `GET ${route}`);
    const payload = unwrapData<unknown>(res);
    const list = Array.isArray(payload)
      ? (payload as Array<Record<string, unknown>>)
      : Array.isArray((payload as { items?: unknown[] })?.items)
        ? ((payload as { items: Array<Record<string, unknown>> }).items)
        : [];
    const found = list.find((row) => row[codeField] === preferredCode) ?? list[0];
    if (found && typeof found.id === 'string') {
      return { id: found.id };
    }
  }
  throw new Error(`Could not resolve ${preferredCode} from ${candidates.join(', ')}`);
}

async function submitAndPost<T = Record<string, unknown>>(
  client: ErpApiClient,
  baseRoute: string,
  id: string,
  comment = 'Tier 3 P2P approval',
): Promise<T> {
  const subRes = await client.post(`${baseRoute}/${id}/submit`, {});
  assertStatus(subRes, [200, 201], `Submit ${baseRoute}/${id}`);
  const sub = unwrapData<{ status?: string }>(subRes);
  if (sub.status === 'PENDING_APPROVAL') {
    assertStatus(
      await client.post(`${baseRoute}/${id}/approve`, { comment }),
      [200, 201],
      `Approve ${baseRoute}/${id}`,
    );
  }
  const postRes = await client.post(`${baseRoute}/${id}/post`, {});
  assertStatus(postRes, [200, 201], `Post ${baseRoute}/${id}`);
  return unwrapData<T>(postRes);
}

describe('Tier 3 Pairwise (02): P2P Chain (Purchasing × Master Data × Inventory MWA × Accounting GRNI/AP × Treasury)', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)('Deterministic P2P Shared Contract Chain', () => {
    it('validates P2P shared contract chain across Purchase DTOs, sequential MWA cost math, GRNI clearing GL balance, and supplier payment allocation', async () => {
      const dto = await loadSharedModule<DtoModule>('dto');
      const money = await loadSharedModule<MoneyModule>('money');

      const partnerId = '11111111-1111-4111-8111-111111111111';
      const itemId = '22222222-2222-4222-8222-222222222222';
      const uomId = '33333333-3333-4333-8333-333333333333';
      const whId = '44444444-4444-4444-8444-444444444444';
      const taxId = '55555555-5555-4555-8555-555555555555';
      const bankId = '66666666-6666-4666-8666-666666666666';
      const poId = '77777777-7777-4777-8777-777777777711';
      const grnId = '77777777-7777-4777-8777-777777777712';
      const billId = '77777777-7777-4777-8777-777777777713';

      const po = dto.createPurchaseDocumentSchema.safeParse({
        docType: 'ORDER',
        partnerId,
        warehouseId: whId,
        docDate: '2026-11-29',
        lines: [{ itemId, uomId, qty: '20.000000', unitPrice: '110.0000', taxId }],
      });
      const grn = dto.createPurchaseDocumentSchema.safeParse({
        docType: 'RECEIPT',
        sourceDocumentId: poId,
        partnerId,
        warehouseId: whId,
        docDate: '2026-11-29',
        lines: [{ itemId, uomId, qty: '10.000000', unitPrice: '100.0000', taxId }],
      });
      const bill = dto.createPurchaseDocumentSchema.safeParse({
        docType: 'BILL',
        sourceDocumentId: grnId,
        supplierInvoiceNo: 'SUPP-INV-2026-01',
        partnerId,
        docDate: '2026-11-29',
        lines: [{ itemId, uomId, qty: '20.000000', unitPrice: '110.0000', taxId }],
      });
      expect(po.success).toBe(true);
      expect(grn.success).toBe(true);
      expect(bill.success).toBe(true);

      const mwaCase = FIXTURE_MONEY_CASES.mwaTwoReceipts;
      const mwaResult = money.calculateMovingWeightedAverage({
        currentQty: mwaCase.initialQty,
        currentTotalValue: mwaCase.initialTotalValue,
        incomingQty: mwaCase.receiptQty,
        incomingUnitCost: mwaCase.receiptUnitCost,
      });
      expect(mwaResult.newQty).toBe(mwaCase.expectedNewQty);
      expect(mwaResult.newTotalValue).toBe(mwaCase.expectedNewValue);
      expect(mwaResult.newAvgUnitCost).toBe(mwaCase.expectedAvgCost);

      const payDto = dto.createPaymentEntrySchema.safeParse({
        paymentType: 'PAYMENT',
        partnerId,
        bankCashAccountId: bankId,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '2530.0000',
        allocations: [
          {
            targetType: 'SUPPLIER_BILL',
            targetId: billId,
            allocatedAmount: '2530.0000',
          },
        ],
      });
      expect(payDto.success).toBe(true);

      // GRN (Dr 1130 Inventory / Cr 2120 GRNI)
      expect(
        money.assertBalanced([
          { baseDebit: '2200.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '2200.0000' },
        ]).isBalanced,
      ).toBe(true);
      // Bill (Dr 2120 GRNI + Dr 1140 VAT Input / Cr 2110 AP)
      expect(
        money.assertBalanced([
          { baseDebit: '2200.0000', baseCredit: '0.0000' },
          { baseDebit: '330.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '2530.0000' },
        ]).isBalanced,
      ).toBe(true);
      // Supplier Payment (Dr 2110 AP / Cr 1112 Bank)
      expect(
        money.assertBalanced([
          { baseDebit: '2530.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '2530.0000' },
        ]).isBalanced,
      ).toBe(true);
    });
  });

  describe.skipIf(!shouldRunLiveApi())('Live P2P End-to-End Integration', () => {
    it('executes live P2P PO -> two sequential GRNs at differing unit costs (MWA update) -> Supplier Bill (GRNI + VAT Input + AP) -> Supplier Payment', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('P2P_IT');

      const uom = await resolveFirstId(client, '/master-data/uoms', 'code', 'PCS');
      const wh = await resolveFirstId(client, '/inventory/warehouses', 'code', 'WH-RYD');
      const supplier = await resolveFirstId(client, '/master-data/partners', 'code', 'SUPP-001');
      const tax = await resolveFirstId(client, '/accounting/tax-rates', 'code', 'VAT15');
      const bank = await resolveFirstId(
        client,
        ['/treasury/bank-cash-accounts', '/treasury/accounts'],
        'code',
        'BANK-RYD',
      );

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `P2P Component ${tag}`,
        nameAr: `مكون مشتريات ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '100.0000',
        salePrice: '200.0000',
        defaultTaxId: tax.id,
      });
      assertStatus(itemRes, [200, 201], 'Create P2P item');
      const item = unwrapData<{ id: string }>(itemRes);

      const poRes = await client.post('/purchasing/documents', {
        docType: 'ORDER',
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '20.000000', unitPrice: '110.0000', taxId: tax.id }],
      });
      assertStatus(poRes, [200, 201], 'Create PO');
      const po = unwrapData<{ id: string }>(poRes);
      await submitAndPost(client, '/purchasing/documents', po.id);

      // GRN #1: 10 @ 100
      const grn1Res = await client.post('/purchasing/documents', {
        docType: 'RECEIPT',
        sourceDocumentId: po.id,
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '10.000000', unitPrice: '100.0000', taxId: tax.id }],
      });
      assertStatus(grn1Res, [200, 201], 'Create GRN #1');
      const grn1 = unwrapData<{ id: string }>(grn1Res);
      await submitAndPost(client, '/purchasing/documents', grn1.id);

      // GRN #2: 10 @ 120 -> MWA = 20 @ 110.0000 = 2200.0000
      const grn2Res = await client.post('/purchasing/documents', {
        docType: 'RECEIPT',
        sourceDocumentId: po.id,
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '10.000000', unitPrice: '120.0000', taxId: tax.id }],
      });
      assertStatus(grn2Res, [200, 201], 'Create GRN #2');
      const grn2 = unwrapData<{ id: string }>(grn2Res);
      await submitAndPost(client, '/purchasing/documents', grn2.id);

      const balRes = await client.get(
        `/inventory/balances?warehouseId=${encodeURIComponent(wh.id)}&itemId=${encodeURIComponent(item.id)}`,
      );
      assertStatus(balRes, 200, 'Fetch inventory balance after MWA');
      const balRaw = unwrapData<unknown>(balRes);
      const rows = Array.isArray(balRaw)
        ? (balRaw as Array<Record<string, unknown>>)
        : ((balRaw as { items?: Array<Record<string, unknown>> }).items ?? []);
      const bal = rows.find((r) => r.itemId === item.id) ?? rows[0];
      expect(bal).toBeDefined();
      expect(bal!.qtyOnHand).toBe('20.000000');
      expect(bal!.avgUnitCost).toBe('110.0000');
      expect(bal!.totalValue).toBe('2200.0000');

      const bill1Res = await client.post('/purchasing/documents', {
        docType: 'BILL',
        sourceDocumentId: grn1.id,
        supplierInvoiceNo: `SINV1-${tag}`,
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '10.000000', unitPrice: '100.0000', taxId: tax.id }],
      });
      assertStatus(bill1Res, [200, 201], 'Create Supplier Bill #1 linked to GRN #1');
      const bill1 = unwrapData<{ id: string }>(bill1Res);
      const postedBill1 = await submitAndPost<{ id: string; grandTotal: string; status: string }>(
        client,
        '/purchasing/documents',
        bill1.id,
      );
      expect(postedBill1.status).toBe('POSTED');
      expect(postedBill1.grandTotal).toBe('1150.0000');

      const bill2Res = await client.post('/purchasing/documents', {
        docType: 'BILL',
        sourceDocumentId: grn2.id,
        supplierInvoiceNo: `SINV2-${tag}`,
        partnerId: supplier.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '10.000000', unitPrice: '120.0000', taxId: tax.id }],
      });
      assertStatus(bill2Res, [200, 201], 'Create Supplier Bill #2 linked to GRN #2');
      const bill2 = unwrapData<{ id: string }>(bill2Res);
      const postedBill2 = await submitAndPost<{ id: string; grandTotal: string; status: string }>(
        client,
        '/purchasing/documents',
        bill2.id,
      );
      expect(postedBill2.status).toBe('POSTED');
      expect(postedBill2.grandTotal).toBe('1380.0000');

      const payRes = await client.post('/treasury/payments', {
        paymentType: 'PAYMENT',
        partnerId: supplier.id,
        bankCashAccountId: bank.id,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '2530.0000',
        allocations: [
          {
            targetType: 'SUPPLIER_BILL',
            targetId: bill1.id,
            allocatedAmount: '1150.0000',
          },
          {
            targetType: 'SUPPLIER_BILL',
            targetId: bill2.id,
            allocatedAmount: '1380.0000',
          },
        ],
      });
      assertStatus(payRes, [200, 201], 'Create Supplier Payment');
      const pay = unwrapData<{ id: string }>(payRes);
      await submitAndPost(client, '/treasury/payments', pay.id);

      const bill1After = unwrapData<{ paidAmount: string; grandTotal: string }>(
        await client.get(`/purchasing/documents/${bill1.id}`),
      );
      expect(bill1After.paidAmount).toBe(bill1After.grandTotal);

      const bill2After = unwrapData<{ paidAmount: string; grandTotal: string }>(
        await client.get(`/purchasing/documents/${bill2.id}`),
      );
      expect(bill2After.paidAmount).toBe(bill2After.grandTotal);
    });

    it('rejects over-allocation against a Supplier Bill and enforces contra-reversal on posted Bill', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('P2PREV');

      const uom = await resolveFirstId(client, '/master-data/uoms', 'code', 'PCS');
      const supplier = await resolveFirstId(client, '/master-data/partners', 'code', 'SUPP-001');
      const tax = await resolveFirstId(client, '/accounting/tax-rates', 'code', 'VAT15');
      const bank = await resolveFirstId(
        client,
        ['/treasury/bank-cash-accounts', '/treasury/accounts'],
        'code',
        'BANK-RYD',
      );

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Bill Rev Item ${tag}`,
        nameAr: `صنف عكس فاتورة ${tag}`,
        baseUomId: uom.id,
        itemType: 'SERVICE',
        standardCost: '0.0000',
        salePrice: '1000.0000',
        defaultTaxId: tax.id,
      });
      assertStatus(itemRes, [200, 201], 'Create item');
      const item = unwrapData<{ id: string }>(itemRes);

      const billRes = await client.post('/purchasing/documents', {
        docType: 'BILL',
        supplierInvoiceNo: `REV-${tag}`,
        partnerId: supplier.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '1.000000', unitPrice: '1000.0000', taxId: tax.id }],
      });
      assertStatus(billRes, [200, 201], 'Create Bill');
      const bill = unwrapData<{ id: string }>(billRes);
      await submitAndPost(client, '/purchasing/documents', bill.id);

      // Over-allocation (1200.0000 > 1150.0000 grandTotal)
      const overRes = await client.post('/treasury/payments', {
        paymentType: 'PAYMENT',
        partnerId: supplier.id,
        bankCashAccountId: bank.id,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '1200.0000',
        allocations: [
          {
            targetType: 'SUPPLIER_BILL',
            targetId: bill.id,
            allocatedAmount: '1200.0000',
          },
        ],
      });
      if (overRes.ok) {
        const overPay = unwrapData<{ id: string }>(overRes);
        const subOver = await client.post(`/treasury/payments/${overPay.id}/submit`, {});
        if (subOver.ok) {
          if (unwrapData<{ status?: string }>(subOver).status === 'PENDING_APPROVAL') {
            await client.post(`/treasury/payments/${overPay.id}/approve`, { comment: 'Check over' });
          }
          const postOver = await client.post(`/treasury/payments/${overPay.id}/post`, {});
          assertErrorEnvelope(postOver, [400, 409, 422], 'Reject over-allocated payment post');
        } else {
          assertErrorEnvelope(subOver, [400, 409, 422], 'Reject over-allocated payment submit');
        }
      } else {
        assertErrorEnvelope(overRes, [400, 409, 422], 'Reject over-allocated payment create');
      }

      // Contra-reversal on unallocated posted Bill
      const revRes = await client.post(`/purchasing/documents/${bill.id}/reverse`, {
        reason: `Reverse ${tag}`,
      });
      assertStatus(revRes, [200, 201], 'Reverse Supplier Bill');
      const reversed = unwrapData<{ status: string }>(await client.get(`/purchasing/documents/${bill.id}`));
      expect(reversed.status).toBe('REVERSED');
    });
  });
});
