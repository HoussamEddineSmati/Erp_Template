import { describe, expect, it } from 'vitest';
import { decodeZatcaTlvQr, encodeZatcaTlvQr } from '../einvoice-qr';

describe('@erp/shared ZATCA TLV QR encoder', () => {
  it('round-trips ASCII tags 1-5 cleanly', () => {
    const payload = encodeZatcaTlvQr({
      sellerName: 'Al-Noor Trading Co.',
      vatNumber: '300000000000003',
      timestampIso: '2026-05-01T10:30:00Z',
      totalWithVat: '1150.00',
      vatTotal: '150.00',
    });

    const decoded = decodeZatcaTlvQr(payload);
    expect(decoded).toEqual({
      1: 'Al-Noor Trading Co.',
      2: '300000000000003',
      3: '2026-05-01T10:30:00Z',
      4: '1150.00',
      5: '150.00',
    });
  });

  it('uses strict UTF-8 byte lengths (not char length) for Arabic seller names', () => {
    const arabicSeller = 'شركة النور للتجارة والمقاولات';
    const expectedByteLength = Buffer.byteLength(arabicSeller, 'utf8');
    expect(expectedByteLength).toBeGreaterThan(arabicSeller.length);

    const payload = encodeZatcaTlvQr({
      sellerName: arabicSeller,
      vatNumber: '300000000000003',
      timestampIso: '2026-05-01T10:30:00Z',
      totalWithVat: '4025.00',
      vatTotal: '525.00',
    });

    const rawBytes = Buffer.from(payload, 'base64');
    expect(rawBytes[0]).toBe(1);
    expect(rawBytes[1]).toBe(expectedByteLength);

    const decoded = decodeZatcaTlvQr(payload);
    expect(decoded[1]).toBe(arabicSeller);
  });

  it('handles unsigned byte lengths between 128 and 255 UTF-8 bytes', () => {
    const longName = 'A'.repeat(200);
    const payload = encodeZatcaTlvQr({
      sellerName: longName,
      vatNumber: '300000000000003',
      timestampIso: '2026-05-01T10:30:00Z',
      totalWithVat: '115.00',
      vatTotal: '15.00',
    });

    const rawBytes = Buffer.from(payload, 'base64');
    expect(rawBytes[1]).toBe(200);
    expect(decodeZatcaTlvQr(payload)[1]).toBe(longName);
  });

  it('rejects empty fields, >255 UTF-8 byte values, and truncated TLV payloads', () => {
    expect(() =>
      encodeZatcaTlvQr({
        sellerName: '',
        vatNumber: '300000000000003',
        timestampIso: '2026-05-01T10:30:00Z',
        totalWithVat: '115.00',
        vatTotal: '15.00',
      }),
    ).toThrow(RangeError);

    expect(() =>
      encodeZatcaTlvQr({
        sellerName: 'ش'.repeat(130), // 260 UTF-8 bytes
        vatNumber: '300000000000003',
        timestampIso: '2026-05-01T10:30:00Z',
        totalWithVat: '115.00',
        vatTotal: '15.00',
      }),
    ).toThrow(RangeError);

    const valid = encodeZatcaTlvQr({
      sellerName: 'Test',
      vatNumber: '300000000000003',
      timestampIso: '2026-05-01T10:30:00Z',
      totalWithVat: '115.00',
      vatTotal: '15.00',
    });
    const rawValid = Buffer.from(valid, 'base64');
    const truncatedValue = rawValid.subarray(0, 4).toString('base64');
    const truncatedHeader = rawValid.subarray(0, 7).toString('base64');
    expect(() => decodeZatcaTlvQr(truncatedValue)).toThrow();
    expect(() => decodeZatcaTlvQr(truncatedHeader)).toThrow();
    expect(() => decodeZatcaTlvQr('')).toThrow();
  });
});
