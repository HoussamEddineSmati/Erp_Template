import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasSharedPackage, loadSharedModule } from '../helpers/env.js';
import { FIXTURE_MONEY_CASES } from '../helpers/fixtures.js';

interface MoneyModule {
  toDecimal: (v: string | number) => { plus: (x: string | number) => string | number };
  roundMoney: (v: string | number) => string;
  addMoney: (a: string | number, b: string | number) => string;
  calculateLineAmounts: (input: {
    qty: string | number;
    unitPrice: string | number;
    discountAmount?: string | number;
    taxRatePercent?: string | number;
  }) => {
    lineSubtotal: string;
    discountAmount: string;
    taxableAmount: string;
    taxAmount: string;
    lineTotal: string;
  };
  calculateDocumentTotals: (
    lines: ReadonlyArray<{
      lineSubtotal: string | number;
      discountAmount?: string | number;
      taxableAmount?: string | number;
      taxAmount: string | number;
      lineTotal: string | number;
    }>,
  ) => {
    subtotal: string;
    discountTotal: string;
    taxableTotal: string;
    taxTotal: string;
    grandTotal: string;
  };
  convertCurrency: (input: { amount: string | number; exchangeRate: string | number }) => string;
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => {
    totalDebit: string;
    totalCredit: string;
    difference: string;
    isBalanced: boolean;
  };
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
}

describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
  'Tier 1 (F3): @erp/shared Decimal.js Money Math — Happy Path',
  () => {
    it('eliminates IEEE-754 float drift on classic decimal additions and multiplications', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const { a, b, expectedSum } = FIXTURE_MONEY_CASES.ieee754Classic;
      expect(money.addMoney(a, b)).toBe(expectedSum);
      expect(money.roundMoney('19.99')).toBe('19.9900');
      expect(
        money.calculateLineAmounts({ qty: 3, unitPrice: '19.99' }).lineSubtotal,
      ).toBe('59.9700');
    });

    it('calculates line subtotal, discount, 15% VAT, and line total to 4 decimal places', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const c = FIXTURE_MONEY_CASES.discountedVatLine;
      const res = money.calculateLineAmounts({
        qty: c.qty,
        unitPrice: c.unitPrice,
        discountAmount: c.discountAmount,
        taxRatePercent: c.taxRate,
      });

      expect(res.lineSubtotal).toBe(c.expectedSubtotal);
      expect(res.taxableAmount).toBe(c.expectedTaxable);
      expect(res.taxAmount).toBe(c.expectedTax);
      expect(res.lineTotal).toBe(c.expectedTotal);
    });

    it('aggregates calculateDocumentTotals across mixed 15% VAT and 0% VAT lines', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const line1 = money.calculateLineAmounts({
        qty: '2.000000',
        unitPrice: '500.0000',
        discountAmount: '100.0000',
        taxRatePercent: '15.000000',
      });
      const line2 = money.calculateLineAmounts({
        qty: '4.000000',
        unitPrice: '50.0000',
        discountAmount: '0.0000',
        taxRatePercent: '0.000000',
      });
      const doc = money.calculateDocumentTotals([line1, line2]);

      expect(doc.subtotal).toBe('1200.0000');
      expect(doc.discountTotal).toBe('100.0000');
      expect(doc.taxableTotal).toBe('1100.0000');
      expect(doc.taxTotal).toBe('135.0000');
      expect(doc.grandTotal).toBe('1235.0000');
    });

    it('converts foreign currencies (USD->SAR & EUR->SAR) accurately using 6dp exchange rates', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const fx = FIXTURE_MONEY_CASES.fxUsdToSar;
      expect(
        money.convertCurrency({ amount: fx.amount, exchangeRate: fx.exchangeRate }),
      ).toBe(fx.expectedBaseAmount);
      expect(
        money.convertCurrency({ amount: '200.0000', exchangeRate: '4.062500' }),
      ).toBe('812.5000');
    });

    it('computes Moving Weighted Average (MWA) across sequential stock receipts', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const mwa = FIXTURE_MONEY_CASES.mwaTwoReceipts;
      const next = money.calculateMovingWeightedAverage({
        currentQty: mwa.initialQty,
        currentTotalValue: mwa.initialTotalValue,
        incomingQty: mwa.receiptQty,
        incomingUnitCost: mwa.receiptUnitCost,
      });

      expect(next.newQty).toBe(mwa.expectedNewQty);
      expect(next.newTotalValue).toBe(mwa.expectedNewValue);
      expect(next.newAvgUnitCost).toBe(mwa.expectedAvgCost);
    });

    it('assertBalanced reports isBalanced=true with zero difference on balanced multi-line entries', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const result = money.assertBalanced([
        { baseDebit: '1150.0000', baseCredit: '0.0000' },
        { baseDebit: '0.0000', baseCredit: '1000.0000' },
        { baseDebit: '0.0000', baseCredit: '150.0000' },
      ]);
      expect(result.isBalanced).toBe(true);
      expect(result.totalDebit).toBe('1150.0000');
      expect(result.totalCredit).toBe('1150.0000');
      expect(result.difference).toBe('0.0000');
    });
  },
);
