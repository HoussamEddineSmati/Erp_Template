import {
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  assertFxPlugWithinBound,
  assertMoneyWithinRange,
  assertNoPostedChildren,
  assertQtyWithinCapacity,
  assertQtyWithinRange,
  assertReversalDateNotBeforeOriginal,
  enforceBaseCurrencyRate,
  maxFxRoundingPlug,
  qtyMapFromLines,
  toBaseAmount,
} from '../modules/domains/commercial-integrity/commercial-integrity';

describe('commercial-integrity primitives (R2 hardening)', () => {
  it('enforceBaseCurrencyRate forces rate 1 for the base currency and rejects other rates', () => {
    expect(enforceBaseCurrencyRate('SAR', 'SAR', undefined)).toBe('1.000000');
    expect(enforceBaseCurrencyRate('sar', 'SAR', '1')).toBe('1.000000');
    expect(enforceBaseCurrencyRate('SAR', 'SAR', '1.0000004')).toBe('1.000000');
    expect(() => enforceBaseCurrencyRate('SAR', 'SAR', '50')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => enforceBaseCurrencyRate('SAR', 'SAR', '0.000001')).toThrow(
      UnprocessableEntityException,
    );
    // foreign currency is left to the caller
    expect(enforceBaseCurrencyRate('USD', 'SAR', '3.75')).toBeNull();
  });

  it('toBaseAmount converts with decimal math (no float drift)', () => {
    expect(toBaseAmount('9999.0000', '3.750000')).toBe('37496.2500');
    expect(toBaseAmount('0.1000', '3')).toBe('0.3000');
  });

  it('assertMoneyWithinRange / assertQtyWithinRange enforce numeric(19,4) / numeric(19,6) ceilings', () => {
    expect(() => assertMoneyWithinRange('999999999999999.9999', 'x')).not.toThrow();
    expect(() => assertMoneyWithinRange('1000000000000000', 'x')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => assertMoneyWithinRange('-1000000000000000', 'x')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => assertQtyWithinRange('9999999999999.999999', 'q')).not.toThrow();
    expect(() => assertQtyWithinRange('10000000000000', 'q')).toThrow(
      UnprocessableEntityException,
    );
  });

  it('FX rounding plug is bounded by 0.0001 per journal line', () => {
    expect(maxFxRoundingPlug(4)).toBe('0.0004');
    expect(maxFxRoundingPlug(0)).toBe('0.0001');
    expect(() => assertFxPlugWithinBound('0.0004', 4, 'X-1')).not.toThrow();
    expect(() => assertFxPlugWithinBound('0.0005', 4, 'X-1')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => assertFxPlugWithinBound('12.0000', 3, 'X-1')).toThrow(
      /exceeds the maximum allowed rounding drift/,
    );
  });

  it('reversal postingDate may not precede the original posting date', () => {
    expect(() => assertReversalDateNotBeforeOriginal(undefined, '2026-05-10')).not.toThrow();
    expect(() => assertReversalDateNotBeforeOriginal('2026-05-10', null)).not.toThrow();
    expect(() => assertReversalDateNotBeforeOriginal('2026-05-10', '2026-05-10')).not.toThrow();
    expect(() => assertReversalDateNotBeforeOriginal('2026-05-11', '2026-05-10')).not.toThrow();
    expect(() => assertReversalDateNotBeforeOriginal('2026-05-09', '2026-05-10')).toThrow(
      UnprocessableEntityException,
    );
  });

  it('assertQtyWithinCapacity sums used + requested per item and gives unlisted items zero capacity', () => {
    const lines = qtyMapFromLines([
      { itemId: 'a', baseQty: '2.000000' },
      { itemId: 'a', baseQty: '1.500000' },
    ]);
    expect(lines.get('a')).toBe('3.500000');
    const run = (cap: string, used: string, itemId = 'a') =>
      assertQtyWithinCapacity({
        requested: lines,
        capacity: new Map([[itemId, cap]]),
        used: new Map([['a', used]]),
        capacityLabel: 'ordered',
        usedLabel: 'delivered',
      });
    expect(() => run('5.000000', '1.500000')).not.toThrow();
    expect(() => run('5.000000', '1.500001')).toThrow(UnprocessableEntityException);
    expect(() => run('9', '0', 'b')).toThrow(/exceeds ordered quantity 0\.000000/);
  });

  it('assertNoPostedChildren raises 409 listing the blocking documents', () => {
    expect(() => assertNoPostedChildren([], 'blocked')).not.toThrow();
    expect(() =>
      assertNoPostedChildren(
        [{ id: '1', doc_type: 'INVOICE', doc_number: 'SINV-1' }],
        'blocked',
      ),
    ).toThrow(ConflictException);
    expect(() =>
      assertNoPostedChildren(
        [{ id: '1', doc_type: 'INVOICE', doc_number: 'SINV-1' }],
        'blocked',
      ),
    ).toThrow(/blocked: SINV-1/);
  });
});
