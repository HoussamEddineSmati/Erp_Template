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
  createAndPostSalesInvoice,
  createStockItem,
  resolveAccountByCode,
  resolveSeededContext,
  submitApprovePostDoc,
} from './_scenario-helpers.js';

interface DtoModule {
  createPartnerSchema: { safeParse: (v: unknown) => { success: boolean } };
}

interface MoneyModule {
  subMoney: (a: string | number, b: string | number) => string;
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => { isBalanced: boolean };
}

describe('Tier 4 Scenario S10: Dual-Role BOTH Partner Ledger Across AR (1120) & AP (2110)', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S10 Dual-Role Partner DTO & Separate AR/AP Math',
    () => {
      it('validates BOTH partner DTO with arAccountId/apAccountId and verifies separate AR/AP net balances', async () => {
        const dto = await loadSharedModule<DtoModule>('dto');
        const money = await loadSharedModule<MoneyModule>('money');

        const arId = '11111111-1111-4111-8111-111111111111';
        const apId = '22222222-2222-4222-8222-222222222222';
        expect(
          dto.createPartnerSchema.safeParse({
            code: 'BOTH-TEST-01',
            partnerType: 'BOTH',
            nameEn: 'Dual Role Co.',
            nameAr: 'شركة مزدوجة',
            arAccountId: arId,
            apAccountId: apId,
          }).success,
        ).toBe(true);

        expect(money.subMoney('3450.0000', '1500.0000')).toBe('1950.0000');
        expect(money.subMoney('2300.0000', '1000.0000')).toBe('1300.0000');

        for (const lines of [
          [
            { baseDebit: '2000.0000', baseCredit: '0.0000' },
            { baseDebit: '300.0000', baseCredit: '0.0000' },
            { baseDebit: '0.0000', baseCredit: '2300.0000' },
          ],
          [
            { baseDebit: '3450.0000', baseCredit: '0.0000' },
            { baseDebit: '0.0000', baseCredit: '3000.0000' },
            { baseDebit: '0.0000', baseCredit: '450.0000' },
          ],
          [
            { baseDebit: '1000.0000', baseCredit: '0.0000' },
            { baseDebit: '0.0000', baseCredit: '1000.0000' },
          ],
          [
            { baseDebit: '1500.0000', baseCredit: '0.0000' },
            { baseDebit: '0.0000', baseCredit: '1500.0000' },
          ],
        ]) {
          expect(money.assertBalanced(lines).isBalanced).toBe(true);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S10 Dual-Role Partner AR/AP Subledger Isolation', () => {
    it('posts Bill (2300), Invoice (3450), Payment (1000), and Receipt (1500) for one BOTH partner keeping AR=1950 and AP=1300 separate', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S10');

      const arAcc = await resolveAccountByCode(client, '1120');
      const apAcc = await resolveAccountByCode(client, '2110');

      const partnerRes = await client.post('/master-data/partners', {
        branchId: ctx.branchRydId,
        code: tag,
        partnerType: 'BOTH',
        nameEn: `Dual Partner ${tag}`,
        nameAr: `شريك مزدوج ${tag}`,
        arAccountId: arAcc.id,
        apAccountId: apAcc.id,
        creditLimit: '50000.0000',
      });
      assertStatus(partnerRes, [200, 201], 'Create BOTH partner');
      const partner = unwrapData<{ id: string }>(partnerRes);

      const svcItem = await createStockItem(client, ctx, tag, {
        itemType: 'SERVICE',
        baseUomId: ctx.uomHrId,
        standardCost: '0.0000',
        salePrice: '3000.0000',
      });

      // Supplier Bill: 2000 + 300 VAT = 2300.0000
      const billRes = await client.post('/purchasing/documents', {
        docType: 'BILL',
        supplierInvoiceNo: `B-${tag}`,
        partnerId: partner.id,
        docDate: '2026-11-29',
        lines: [{ itemId: svcItem.id, uomId: ctx.uomHrId, qty: '1.000000', unitPrice: '2000.0000', taxId: ctx.vat15Id }],
      });
      assertStatus(billRes, [200, 201], 'Create Bill for BOTH partner');
      const bill = await submitApprovePostDoc(client, '/purchasing/documents', unwrapData<{ id: string }>(billRes).id);

      // Sales Invoice: 3000 + 450 VAT = 3450.0000
      const inv = await createAndPostSalesInvoice(client, {
        partnerId: partner.id,
        lines: [{ itemId: svcItem.id, uomId: ctx.uomHrId, qty: '1.000000', unitPrice: '3000.0000', taxId: ctx.vat15Id }],
      });

      // Outgoing Payment 1000.0000 -> Bill (AP remaining = 1300.0000)
      const outPayRes = await client.post('/treasury/payments', {
        paymentType: 'PAYMENT',
        partnerId: partner.id,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '1000.0000',
        allocations: [{ targetType: 'SUPPLIER_BILL', targetId: String(bill.id), allocatedAmount: '1000.0000' }],
      });
      assertStatus(outPayRes, [200, 201], 'Create outgoing payment');
      await submitApprovePostDoc(client, '/treasury/payments', unwrapData<{ id: string }>(outPayRes).id);

      // Incoming Receipt 1500.0000 -> Invoice (AR remaining = 1950.0000)
      const inRecRes = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: partner.id,
        bankCashAccountId: ctx.bankRydId,
        paymentDate: '2026-11-29',
        amount: '1500.0000',
        allocations: [{ targetType: 'SALES_INVOICE', targetId: String(inv.id), allocatedAmount: '1500.0000' }],
      });
      assertStatus(inRecRes, [200, 201], 'Create incoming receipt');
      await submitApprovePostDoc(client, '/treasury/payments', unwrapData<{ id: string }>(inRecRes).id);

      const glAr = await client.get(
        `/accounting/reports/general-ledger?accountId=${encodeURIComponent(arAcc.id)}&partnerId=${encodeURIComponent(partner.id)}`,
      );
      assertStatus(glAr, 200, 'GL query 1120 AR by BOTH partner');
      expect(glAr.rawText).toContain('1950.0000');

      const glAp = await client.get(
        `/accounting/reports/general-ledger?accountId=${encodeURIComponent(apAcc.id)}&partnerId=${encodeURIComponent(partner.id)}`,
      );
      assertStatus(glAp, 200, 'GL query 2110 AP by BOTH partner');
      expect(glAp.rawText).toContain('1300.0000');
    });
  });
});
