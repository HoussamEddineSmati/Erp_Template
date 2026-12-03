import { BadRequestException } from '@nestjs/common';
import { decodeZatcaTlvQr } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import { PrintingService } from '../modules/core/printing/printing.service';

describe('PrintingService (F15)', () => {
  const service = new PrintingService({} as ErpDatabase);

  it('renders English HTML with dir="ltr", @media print, zero Google CDNs, and round-trip ZATCA TLV QR', async () => {
    const result = await service.renderDocumentHtml({
      locale: 'en',
      docType: 'SALES_INVOICE',
      docNumber: 'SINV-RYD-2026-00001',
      sellerName: 'Al Noor Trading Co',
      vatNumber: '300000000000003',
      timestampIso: '2026-11-29T10:30:00Z',
      subtotal: '1000.0000',
      vatTotal: '150.0000',
      totalWithVat: '1150.0000',
      buyerName: 'Acme Corp',
    });

    expect(result.direction).toBe('ltr');
    expect(result.html).toContain('<html lang="en" dir="ltr">');
    expect(result.html).toContain('@media print');
    expect(result.html).toContain('SINV-RYD-2026-00001');
    expect(result.html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    expect(result.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(result.qrSvg).toContain('<svg');

    const decoded = decodeZatcaTlvQr(result.qrPayload);
    expect(decoded).toEqual({
      1: 'Al Noor Trading Co',
      2: '300000000000003',
      3: '2026-11-29T10:30:00Z',
      4: '1150.0000',
      5: '150.0000',
    });
  });

  it('renders Arabic HTML with dir="rtl", Arabic headings, and UTF-8 Arabic ZATCA TLV QR', async () => {
    const result = await service.renderDocumentHtml({
      locale: 'ar',
      docType: 'SALES_INVOICE',
      docNumber: 'SINV-JED-2026-00002',
      sellerName: 'شركة النور للتجارة',
      sellerNameAr: 'شركة النور للتجارة',
      vatNumber: '310123456700003',
      timestampIso: '2026-11-29T14:00:00Z',
      vatTotal: '300.0000',
      totalWithVat: '2300.0000',
      buyerName: 'عميل الرياض',
    });

    expect(result.direction).toBe('rtl');
    expect(result.html).toContain('<html lang="ar" dir="rtl">');
    expect(result.html).toMatch(/[\u0600-\u06FF]/);
    expect(result.html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);

    const decoded = decodeZatcaTlvQr(result.qrPayload);
    expect(decoded[1]).toBe('شركة النور للتجارة');
    expect(decoded[4]).toBe('2300.0000');
  });

  it('HTML-escapes XSS payloads in seller, buyer, and line descriptions', async () => {
    const xss = '<script>alert("xss")</script>';
    const result = await service.renderDocumentHtml({
      locale: 'en',
      docType: 'SALES_INVOICE',
      docNumber: 'SINV-XSS-00001',
      sellerName: xss,
      vatNumber: '300000000000003',
      timestampIso: '2026-11-29T12:00:00Z',
      vatTotal: '15.0000',
      totalWithVat: '115.0000',
      buyerName: '<img src=x onerror=alert(1)>',
      lines: [
        {
          lineNo: 1,
          description: '<b>Widget</b>',
          qty: '1.000000',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxAmount: '15.0000',
          lineTotal: '115.0000',
        },
      ],
    });

    expect(result.html).not.toContain('<script>alert("xss")</script>');
    expect(result.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(result.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(result.html).toContain('&lt;b&gt;Widget&lt;/b&gt;');
  });

  it('throws BadRequestException (400) instead of RangeError (500) when ZATCA TLV field exceeds 255 UTF-8 bytes', async () => {
    const oversizedArabicSeller = 'ش'.repeat(140); // 280 UTF-8 bytes (> 255)
    await expect(
      service.renderDocumentHtml({
        locale: 'ar',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-BIG-00001',
        sellerName: oversizedArabicSeller,
        vatNumber: '300000000000003',
        timestampIso: '2026-11-29T12:00:00Z',
        vatTotal: '15.0000',
        totalWithVat: '115.0000',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
