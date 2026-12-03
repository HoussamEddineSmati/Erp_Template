import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasSharedPackage, loadSharedModule } from '../helpers/env.js';
import { FIXTURE_JOURNAL_TEMPLATES } from '../helpers/fixtures.js';

interface MoneyModule {
  roundMoney: (v: string | number) => string;
  roundQty: (v: string | number) => string;
  roundRate: (v: string | number) => string;
  calculateLineAmounts: (input: {
    qty: string | number;
    unitPrice: string | number;
    discountAmount?: string | number;
    taxRatePercent?: string | number;
  }) => {
    lineSubtotal: string;
    taxAmount: string;
    lineTotal: string;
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
  'Tier 2 (F3): @erp/shared Decimal.js Money Math — Boundary & Rejection Cases',
  () => {
    it('preserves full NUMERIC(19,4) large monetary precision without IEEE-754 truncation', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      expect(money.roundMoney('999999999999999.9999')).toBe('999999999999999.9999');
    });

    it('preserves 6 decimal places for micro quantities and non-terminating FX rates', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      expect(money.roundQty('0.000001')).toBe('0.000001');
      expect(money.roundRate('0.266667')).toBe('0.266667');
      expect(
        money.convertCurrency({ amount: '1000.0000', exchangeRate: '0.266667' }),
      ).toBe('266.6670');
    });

    it('applies deterministic ROUND_HALF_UP tie-breaking at 4th decimal place', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      expect(money.roundMoney('10.00005')).toBe('10.0001');
      expect(money.roundMoney('10.00004')).toBe('10.0000');
    });

    it('assertBalanced flags 0.0001 smallest monetary unit imbalance with isBalanced=false', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      const result = money.assertBalanced([...FIXTURE_JOURNAL_TEMPLATES.unbalancedBySmallestUnit]);
      expect(result.isBalanced).toBe(false);
      expect(result.difference).toBe('0.0001');
    });

    it('rejects malformed NaN, Infinity, empty strings, negative quantities, or discount exceeding subtotal', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      expect(() => money.roundMoney('not-a-number')).toThrow();
      expect(() => money.roundMoney('')).toThrow();
      expect(() => money.roundMoney(Infinity)).toThrow();
      expect(() =>
        money.calculateLineAmounts({ qty: '-1', unitPrice: '100.0000' }),
      ).toThrow();
      expect(() =>
        money.calculateLineAmounts({
          qty: '1',
          unitPrice: '100.0000',
          discountAmount: '150.0000',
        }),
      ).toThrow();
      expect(() =>
        money.convertCurrency({ amount: '100.0000', exchangeRate: '0' }),
      ).toThrow();
    });

    it('rejects non-positive incomingQty in Moving Weighted Average and handles zero-cost stock cleanly', async () => {
      const money = await loadSharedModule<MoneyModule>('money');
      expect(() =>
        money.calculateMovingWeightedAverage({
          currentQty: '10.000000',
          currentTotalValue: '1000.0000',
          incomingQty: '0.000000',
          incomingUnitCost: '100.0000',
        }),
      ).toThrow();

      const zeroCost = money.calculateMovingWeightedAverage({
        currentQty: '0.000000',
        currentTotalValue: '0.0000',
        incomingQty: '10.000000',
        incomingUnitCost: '0.0000',
      });
      expect(zeroCost.newQty).toBe('10.000000');
      expect(zeroCost.newAvgUnitCost).toBe('0.0000');
    });
  },
);
