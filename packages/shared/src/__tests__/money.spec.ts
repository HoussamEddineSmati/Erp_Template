import { describe, expect, it } from 'vitest';
import {
  addMoney,
  assertBalanced,
  calculateDocumentTotals,
  calculateLineAmounts,
  calculateMovingWeightedAverage,
  compareDecimal,
  convertCurrency,
  mulMoney,
  roundMoney,
  roundQty,
  roundRate,
  subMoney,
  toDecimal,
} from '../money';

describe('@erp/shared money math', () => {
  it('avoids IEEE-754 floating-point drift on 0.1 + 0.2 and HALF_UP rounding', () => {
    expect(addMoney('0.1', '0.2')).toBe('0.3000');
    expect(subMoney('1.0000', '0.9000')).toBe('0.1000');
    expect(mulMoney('19.99', '1.15')).toBe('22.9885');
    expect(roundMoney('1.00005')).toBe('1.0001');
    expect(roundMoney('1.00004')).toBe('1.0000');
    expect(roundMoney('-0.00001')).toBe('0.0000');
    expect(roundQty('12.1234565')).toBe('12.123457');
    expect(roundRate('3.75')).toBe('3.750000');
    expect(compareDecimal('10.0000', '10')).toBe(0);
    expect(compareDecimal('9.9999', '10.0000')).toBe(-1);
  });

  it('rejects NaN, Infinity, empty strings, and non-numeric strings', () => {
    expect(() => toDecimal('')).toThrow();
    expect(() => toDecimal('   ')).toThrow();
    expect(() => toDecimal(Number.NaN)).toThrow();
    expect(() => toDecimal(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => toDecimal(Number.NEGATIVE_INFINITY)).toThrow();
    expect(() => toDecimal('not-a-number')).toThrow();
  });

  it('computes line amounts with 15% VAT, discount, and zero tax', () => {
    const lineWithVat = calculateLineAmounts({
      qty: '3',
      unitPrice: '100.0000',
      discountAmount: '20.0000',
      taxRatePercent: '15',
    });

    expect(lineWithVat).toEqual({
      lineSubtotal: '300.0000',
      discountAmount: '20.0000',
      taxableAmount: '280.0000',
      taxAmount: '42.0000',
      lineTotal: '322.0000',
    });

    const zeroTaxLine = calculateLineAmounts({
      qty: '2.500000',
      unitPrice: '40.0000',
      taxRatePercent: '0',
    });

    expect(zeroTaxLine).toEqual({
      lineSubtotal: '100.0000',
      discountAmount: '0.0000',
      taxableAmount: '100.0000',
      taxAmount: '0.0000',
      lineTotal: '100.0000',
    });
  });

  it('rejects discount exceeding line subtotal (including sub-4dp) or negative quantities/prices', () => {
    expect(() =>
      calculateLineAmounts({
        qty: '1',
        unitPrice: '50.0000',
        discountAmount: '50.0001',
        taxRatePercent: '15',
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateLineAmounts({
        qty: '1',
        unitPrice: '10.0000',
        discountAmount: '10.00004',
        taxRatePercent: '15',
      }),
    ).toThrow(RangeError);

    expect(() =>
      calculateLineAmounts({
        qty: '-1',
        unitPrice: '50.0000',
      }),
    ).toThrow(RangeError);
  });

  it('aggregates multi-line document totals accurately', () => {
    const l1 = calculateLineAmounts({
      qty: '2',
      unitPrice: '3500.0000',
      discountAmount: '100.0000',
      taxRatePercent: '15',
    });
    const l2 = calculateLineAmounts({
      qty: '5',
      unitPrice: '180.0000',
      taxRatePercent: '15',
    });

    const totals = calculateDocumentTotals([l1, l2]);
    expect(totals).toEqual({
      subtotal: '7900.0000',
      discountTotal: '100.0000',
      taxableTotal: '7800.0000',
      taxTotal: '1170.0000',
      grandTotal: '8970.0000',
    });
  });

  it('converts currencies with 6dp FX rate and rejects non-positive FX rate', () => {
    expect(
      convertCurrency({ amount: '1000.0000', exchangeRate: '3.750000' }),
    ).toBe('3750.0000');
    expect(
      convertCurrency({ amount: '123.4500', exchangeRate: '4.051234' }),
    ).toBe('500.1248');
    expect(() =>
      convertCurrency({ amount: '100.0000', exchangeRate: '0' }),
    ).toThrow(RangeError);
    expect(() =>
      convertCurrency({ amount: '100.0000', exchangeRate: '-1.5' }),
    ).toThrow(RangeError);
  });

  it('validates double-entry debit/credit balance equality to 4 decimal places', () => {
    const balanced = assertBalanced([
      { baseDebit: '1150.0000', baseCredit: '0.0000' },
      { baseDebit: '0.0000', baseCredit: '1000.0000' },
      { baseDebit: '0.0000', baseCredit: '150.0000' },
    ]);
    expect(balanced).toEqual({
      totalDebit: '1150.0000',
      totalCredit: '1150.0000',
      difference: '0.0000',
      isBalanced: true,
    });

    const imbalanced = assertBalanced([
      { baseDebit: '100.0001', baseCredit: '0.0000' },
      { baseDebit: '0.0000', baseCredit: '100.0000' },
    ]);
    expect(imbalanced.isBalanced).toBe(false);
    expect(imbalanced.difference).toBe('0.0001');

    const empty = assertBalanced([]);
    expect(empty).toEqual({
      totalDebit: '0.0000',
      totalCredit: '0.0000',
      difference: '0.0000',
      isBalanced: false,
    });

    const singleLine = assertBalanced([
      { baseDebit: '0.0000', baseCredit: '0.0000' },
    ]);
    expect(singleLine.isBalanced).toBe(false);

    const sub4dpImbalance = assertBalanced([
      { baseDebit: '10.00004', baseCredit: '0.0000' },
      { baseDebit: '0.0000', baseCredit: '10.0000' },
    ]);
    expect(sub4dpImbalance.isBalanced).toBe(false);
    expect(sub4dpImbalance.difference).toBe('0.00004');
  });

  it('calculates Moving Weighted Average (MWA) across initial and subsequent receipts', () => {
    const firstReceipt = calculateMovingWeightedAverage({
      currentQty: '0',
      currentTotalValue: '0',
      incomingQty: '10',
      incomingUnitCost: '100.0000',
    });
    expect(firstReceipt).toEqual({
      newQty: '10.000000',
      newTotalValue: '1000.0000',
      newAvgUnitCost: '100.0000',
    });

    const secondReceipt = calculateMovingWeightedAverage({
      currentQty: firstReceipt.newQty,
      currentTotalValue: firstReceipt.newTotalValue,
      incomingQty: '10',
      incomingUnitCost: '125.0000',
    });
    expect(secondReceipt).toEqual({
      newQty: '20.000000',
      newTotalValue: '2250.0000',
      newAvgUnitCost: '112.5000',
    });

    expect(() =>
      calculateMovingWeightedAverage({
        currentQty: '10',
        currentTotalValue: '1000',
        incomingQty: '0',
        incomingUnitCost: '50',
      }),
    ).toThrow(RangeError);
  });
});
