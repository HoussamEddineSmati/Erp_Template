import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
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
  createAndPostGrn,
  createAndPostSalesInvoice,
  createStockItem,
  resolveAccountByCode,
  resolveSeededContext,
  submitApprovePostDoc,
} from './_scenario-helpers.js';

interface MoneyModule {
  roundRate: (v: string | number) => string;
  convertCurrency: (input: { amount: string | number; exchangeRate: string | number }) => string;
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => { totalDebit: string; totalCredit: string; isBalanced: boolean };
}

describe('Tier 4 Scenario S03: Multi-Currency FX Purchase & Sale (USD/SAR) with Realized FX Reconciliation', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S03 6dp FX Precision & Realized FX Gain/Loss Balance',
    () => {
      it('verifies 6dp FX rate rounding, USD->SAR conversion, schema scale 6, and balanced realized FX loss journal', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        await loadDatabaseModule('schema');

        expect(money.roundRate('3.751234')).toBe('3.751234');
        expect(
          money.convertCurrency({ amount: '1000.0000', exchangeRate: '3.751234' }),
        ).toBe('3751.2340');

        const fxBalance = money.assertBalanced([
          { baseDebit: '3750.0000', baseCredit: '0.0000' }, // Dr AP
          { baseDebit: '30.0000', baseCredit: '0.0000' },   // Dr 5220 FX Loss
          { baseDebit: '0.0000', baseCredit: '3780.0000' }, // Cr Bank
        ]);
        expect(fxBalance.isBalanced).toBe(true);
        expect(fxBalance.totalDebit).toBe('3780.0000');

        const acctSchema = readTextRel('packages/database/src/schema/accounting.schema.ts');
        const commSchema = readTextRel('packages/database/src/schema/commercial.schema.ts');
        expect(acctSchema).toMatch(/rate[\s\S]*precision:\s*19[\s\S]*scale:\s*6/);
        expect(commSchema).toMatch(/exchange_rate[\s\S]*precision:\s*19[\s\S]*scale:\s*6/);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S03 Multi-Currency USD/SAR Cycle', () => {
    it('stores 6dp USD->SAR exchange rate, posts USD Bill & Sales Invoice, and reconciles realized FX settlement', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S03');

      const fxRes = await client.post('/accounting/exchange-rates', {
        fromCurrency: 'USD',
        toCurrency: 'SAR',
        rate: '3.751234',
        effectiveDate: '2026-06-01',
      });
      assertStatus(fxRes, [200, 201, 409], 'Create/upsert 6dp USD->SAR exchange rate');

      const item = await createStockItem(client, ctx, tag, {
        standardCost: '375.0000',
        salePrice: '750.0000',
      });

      const grn = await createAndPostGrn(client, {
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        currencyCode: 'USD',
        exchangeRate: '3.750000',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '100.0000', taxId: ctx.vat0Id }],
      });

      const billRes = await client.post('/purchasing/documents', {
        docType: 'BILL',
        sourceDocumentId: String(grn.id),
        supplierInvoiceNo: `USD-${tag}`,
        partnerId: ctx.supplierId,
        warehouseId: ctx.whRydId,
        docDate: '2026-11-29',
        currencyCode: 'USD',
        exchangeRate: '3.750000',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '100.0000', taxId: ctx.vat0Id }],
      });
      assertStatus(billRes, [200, 201], 'Create USD Supplier Bill');
      await submitApprovePostDoc(client, '/purchasing/documents', unwrapData<{ id: string }>(billRes).id);

      const inv = await createAndPostSalesInvoice(client, {
        partnerId: ctx.customerId,
        warehouseId: ctx.whRydId,
        currencyCode: 'USD',
        exchangeRate: '3.750000',
        lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '200.0000', taxId: ctx.vat0Id }],
      });
      expect(inv.currencyCode).toBe('USD');

      if (inv.journalEntryId) {
        const jeRes = await client.get(`/accounting/journals/${String(inv.journalEntryId)}`);
        assertStatus(jeRes, 200, 'Fetch USD Sales Invoice journal entry');
        expect(jeRes.rawText).toContain('7500.0000');
      }

      // Realized FX settlement journal: Dr 2110 AP 3750, Dr 5220 FX Loss 30, Cr 1112 Bank 3780
      const apAcc = await resolveAccountByCode(client, '2110');
      const fxLossAcc = await resolveAccountByCode(client, '5220');
      const bankAcc = await resolveAccountByCode(client, '1112');

      const fxJeRes = await client.post('/accounting/journals', {
        postingDate: '2026-11-29',
        memo: `Realized FX settlement ${tag}`,
        lines: [
          { accountId: apAcc.id, partnerId: ctx.supplierId, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '3750.0000', credit: '0.0000' },
          { accountId: fxLossAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '30.0000', credit: '0.0000' },
          { accountId: bankAcc.id, currencyCode: 'SAR', exchangeRate: '1.000000', debit: '0.0000', credit: '3780.0000' },
        ],
      });
      assertStatus(fxJeRes, [200, 201], 'Post realized FX loss journal');
      const fxJe = unwrapData<{ totalDebit: string; totalCredit: string }>(fxJeRes);
      expect(fxJe.totalDebit).toBe('3780.0000');
      expect(fxJe.totalCredit).toBe('3780.0000');
    });
  });
});
