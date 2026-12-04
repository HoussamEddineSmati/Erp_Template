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
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  createAndPostGrn,
  createAndPostSalesInvoice,
  createStockItem,
  fetchStockBalance,
  resolveSeededContext,
  submitApprovePostDoc,
} from './_scenario-helpers.js';

interface MoneyModule {
  addMoney: (a: string | number, b: string | number) => string;
  subMoney: (a: string | number, b: string | number) => string;
  calculateLineAmounts: (input: {
    qty: string | number;
    unitPrice: string | number;
    taxRatePercent?: string | number;
  }) => { lineTotal: string };
}

interface DtoModule {
  createPaymentEntrySchema: { safeParse: (v: unknown) => { success: boolean } };
}

describe('Tier 4 Scenario S02: Partial Deliveries & Partial Multi-Invoice Payment Allocations', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S02 Partial Split & Allocation Boundary Contracts',
    () => {
      it('verifies partial delivery totals sum to order total and createPaymentEntrySchema enforces allocation <= payment amount', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        const dto = await loadSharedModule<DtoModule>('dto');

        const part1 = money.calculateLineAmounts({ qty: '4.000000', unitPrice: '1000.0000', taxRatePercent: '15.000000' });
        const part2 = money.calculateLineAmounts({ qty: '6.000000', unitPrice: '1000.0000', taxRatePercent: '15.000000' });
        const full = money.calculateLineAmounts({ qty: '10.000000', unitPrice: '1000.0000', taxRatePercent: '15.000000' });

        expect(part1.lineTotal).toBe('4600.0000');
        expect(part2.lineTotal).toBe('6900.0000');
        expect(money.addMoney(part1.lineTotal, part2.lineTotal)).toBe(full.lineTotal);
        expect(money.subMoney(part2.lineTotal, '1400.0000')).toBe('5500.0000');

        const partnerId = '11111111-1111-4111-8111-111111111111';
        const bankId = '22222222-2222-4222-8222-222222222222';
        const inv1Id = '33333333-3333-4333-8333-333333333331';
        const inv2Id = '33333333-3333-4333-8333-333333333332';

        expect(
          dto.createPaymentEntrySchema.safeParse({
            paymentType: 'RECEIPT',
            partnerId,
            bankCashAccountId: bankId,
            paymentDate: '2026-11-29',
            amount: '1500.0000',
            allocations: [
              { targetType: 'SALES_INVOICE', targetId: inv1Id, allocatedAmount: '1150.0000' },
              { targetType: 'SALES_INVOICE', targetId: inv2Id, allocatedAmount: '350.0000' },
            ],
          }).success,
        ).toBe(true);

        expect(
          dto.createPaymentEntrySchema.safeParse({
            paymentType: 'RECEIPT',
            partnerId,
            bankCashAccountId: bankId,
            paymentDate: '2026-11-29',
            amount: '1500.0000',
            allocations: [
              { targetType: 'SALES_INVOICE', targetId: inv1Id, allocatedAmount: '1150.0000' },
              { targetType: 'SALES_INVOICE', targetId: inv2Id, allocatedAmount: '400.0000' },
            ],
          }).success,
        ).toBe(false);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S02 Partial Deliveries & Partial Payments', () => {
    it('delivers 10 units as 4+6 across two invoices, allocates partial/final receipts, and rejects over-allocation', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S02');

      const item = await createStockItem(client, ctx, tag, {
        standardCost: '600.0000',
        salePrice: '1000.0000',
      });
      const custRes = await client.post('/master-data/partners', {
        branchId: ctx.branchRydId,
        code: tag,
        partnerType: 'CUSTOMER',
        nameEn: `Partial Buyer ${tag}`,
        nameAr: `مشتري جزئي ${tag}`,
        creditLimit: '100000.0000',
      });
      assertStatus(custRes, [200, 201], 'Create S02 customer');
      const customer = unwrapData<{ id: string }>(custRes);

      await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '600.0000', taxId: ctx.vat15Id }],
      });

      const soRes = await client.post('/sales/documents', {
        docType: 'ORDER',
        partnerId: customer.id,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
      });
      assertStatus(soRes, [200, 201], 'Create Sales Order (10 PCS)');
      const so = unwrapData<{ id: string }>(soRes);
      await submitApprovePostDoc(client, '/sales/documents', so.id);

      // Partial Delivery #1 (4 PCS) + Invoice #1 (4600.0000)
      const dn1Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        sourceDocumentId: so.id,
        partnerId: customer.id,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
      });
      assertStatus(dn1Res, [200, 201], 'Create Partial DN #1');
      const dn1 = unwrapData<{ id: string }>(dn1Res);
      await submitApprovePostDoc(client, '/sales/documents', dn1.id);
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('6.000000');

      const inv1 = await createAndPostSalesInvoice(client, {
        sourceDocumentId: dn1.id,
        partnerId: customer.id,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
      });

      // Partial Delivery #2 (6 PCS) + Invoice #2 (6900.0000)
      const dn2Res = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        sourceDocumentId: so.id,
        partnerId: customer.id,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '6.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
      });
      assertStatus(dn2Res, [200, 201], 'Create Partial DN #2');
      const dn2 = unwrapData<{ id: string }>(dn2Res);
      await submitApprovePostDoc(client, '/sales/documents', dn2.id);
      expect((await fetchStockBalance(client, ctx.whRydId, item.id)).qtyOnHand).toBe('0.000000');

      const inv2 = await createAndPostSalesInvoice(client, {
        sourceDocumentId: dn2.id,
        partnerId: customer.id,
        warehouseId: ctx.whRydId,
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '6.000000', unitPrice: '1000.0000', taxId: ctx.vat15Id }],
      });

      // Receipt #1: 6000.0000 -> 4600.0000 to Inv #1, 1400.0000 to Inv #2
      const pay1Res = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '6000.0000',
        allocations: [
          { targetType: 'SALES_INVOICE', targetId: String(inv1.id), allocatedAmount: '4600.0000' },
          { targetType: 'SALES_INVOICE', targetId: String(inv2.id), allocatedAmount: '1400.0000' },
        ],
      });
      assertStatus(pay1Res, [200, 201], 'Create Receipt #1');
      await submitApprovePostDoc(client, '/treasury/payments', unwrapData<{ id: string }>(pay1Res).id);

      const inv1After = unwrapData<{ paidAmount: string }>(await client.get(`/sales/documents/${inv1.id}`));
      const inv2After = unwrapData<{ paidAmount: string }>(await client.get(`/sales/documents/${inv2.id}`));
      expect(inv1After.paidAmount).toBe('4600.0000');
      expect(inv2After.paidAmount).toBe('1400.0000');

      // Over-allocation attempt (5600 > 5500 remaining on Inv #2)
      const overRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '5600.0000',
        allocations: [
          { targetType: 'SALES_INVOICE', targetId: String(inv2.id), allocatedAmount: '5600.0000' },
        ],
      });
      if (overRes.ok) {
        const overPay = unwrapData<{ id: string }>(overRes);
        const subOver = await client.post(`/treasury/payments/${overPay.id}/submit`, {});
        if (subOver.ok) {
          if (unwrapData<{ status?: string }>(subOver).status === 'PENDING_APPROVAL') {
            assertStatus(
              await client.post(`/treasury/payments/${overPay.id}/approve`, {
                comment: 'Approve before testing over-allocation post rejection',
              }),
              [200, 201],
              'Approve over-allocation payment before post check',
            );
          }
          const failPost = await client.post(`/treasury/payments/${overPay.id}/post`, {});
          assertErrorEnvelope(failPost, [400, 409, 422], 'Reject over-allocation on Inv #2');
        } else {
          assertErrorEnvelope(subOver, [400, 409, 422], 'Reject over-allocation on Inv #2 submit');
        }
      } else {
        assertErrorEnvelope(overRes, [400, 409, 422], 'Reject over-allocation on Inv #2');
      }

      // Final Receipt #2: 5500.0000 -> Inv #2 fully paid
      const pay2Res = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: customer.id,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '5500.0000',
        allocations: [
          { targetType: 'SALES_INVOICE', targetId: String(inv2.id), allocatedAmount: '5500.0000' },
        ],
      });
      assertStatus(pay2Res, [200, 201], 'Create Final Receipt #2');
      await submitApprovePostDoc(client, '/treasury/payments', unwrapData<{ id: string }>(pay2Res).id);

      const inv2Final = unwrapData<{ paidAmount: string; grandTotal: string }>(
        await client.get(`/sales/documents/${inv2.id}`),
      );
      expect(inv2Final.paidAmount).toBe('6900.0000');
      expect(inv2Final.paidAmount).toBe(inv2Final.grandTotal);
    });
  });
});
