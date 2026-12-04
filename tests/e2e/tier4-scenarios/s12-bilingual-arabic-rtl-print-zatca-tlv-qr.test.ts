import { describe, expect, it } from 'vitest';
import { assertStatus } from '../helpers/api-client.js';
import { ErpApiClient } from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import {
  FIXTURE_COMPANY,
  FIXTURE_QR_CASES,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';
import {
  createAndPostSalesInvoice,
  createStockItem,
  resolveSeededContext,
} from './_scenario-helpers.js';

interface QrModule {
  encodeZatcaTlvQr: (input: {
    sellerName: string;
    vatNumber: string;
    timestampIso: string;
    totalWithVat: string;
    vatTotal: string;
  }) => string;
  decodeZatcaTlvQr: (base64: string) => Record<number, string>;
}

describe('Tier 4 Scenario S12: Bilingual Arabic RTL Invoice Printing & ZATCA TLV QR Byte-Level Verification', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S12 ZATCA TLV UTF-8 Byte-Length & Boundary Encoding',
    () => {
      it('verifies UTF-8 byte lengths (51 bytes vs 27 UTF-16 code units) across Tags 1-5 and throws RangeError on empty or >255-byte tags', async () => {
        const qr = await loadSharedModule<QrModule>('einvoice-qr');
        const sample = FIXTURE_QR_CASES.arabicInvoice;

        expect(sample.sellerName.length).toBe(27);
        const expectedUtf8Len = Buffer.byteLength(sample.sellerName, 'utf8');
        expect(expectedUtf8Len).toBe(51);
        expect(expectedUtf8Len).toBeGreaterThan(sample.sellerName.length);

        const b64 = qr.encodeZatcaTlvQr({
          sellerName: sample.sellerName,
          vatNumber: sample.vatNumber,
          timestampIso: sample.timestamp,
          totalWithVat: sample.invoiceTotal,
          vatTotal: sample.vatTotal,
        });

        const bytes = Buffer.from(b64, 'base64');
        let offset = 0;
        const expectedTags = [
          [1, sample.sellerName],
          [2, sample.vatNumber],
          [3, sample.timestamp],
          [4, sample.invoiceTotal],
          [5, sample.vatTotal],
        ] as const;

        for (const [tag, rawValue] of expectedTags) {
          expect(bytes[offset]).toBe(tag);
          const byteLen = bytes[offset + 1];
          expect(byteLen).toBe(Buffer.byteLength(rawValue, 'utf8'));
          offset += 2 + (byteLen ?? 0);
        }
        expect(offset).toBe(bytes.length);

        const decoded = qr.decodeZatcaTlvQr(b64);
        expect(decoded[1]).toBe(sample.sellerName);
        expect(decoded[2]).toBe(sample.vatNumber);
        expect(decoded[4]).toBe(sample.invoiceTotal);
        expect(decoded[5]).toBe(sample.vatTotal);

        expect(() =>
          qr.encodeZatcaTlvQr({
            sellerName: '',
            vatNumber: sample.vatNumber,
            timestampIso: sample.timestamp,
            totalWithVat: sample.invoiceTotal,
            vatTotal: sample.vatTotal,
          }),
        ).toThrow(RangeError);

        expect(() =>
          qr.encodeZatcaTlvQr({
            sellerName: 'ش'.repeat(130), // 260 UTF-8 bytes > 255
            vatNumber: sample.vatNumber,
            timestampIso: sample.timestamp,
            totalWithVat: sample.invoiceTotal,
            vatTotal: sample.vatTotal,
          }),
        ).toThrow(RangeError);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live S12 Arabic RTL Print & Persisted ZATCA TLV QR', () => {
    it('posts an Arabic Sales Invoice, decodes persisted TLV QR, and renders RTL Arabic HTML with @media print and zero Google CDNs', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      client.setLocale('ar');
      const qr = await loadSharedModule<QrModule>('einvoice-qr');
      const ctx = await resolveSeededContext(client);
      const tag = runTag('S12');

      const svcItem = await createStockItem(client, ctx, tag, {
        itemType: 'SERVICE',
        baseUomId: ctx.uomHrId,
        standardCost: '0.0000',
        salePrice: '2000.0000',
      });

      const inv = await createAndPostSalesInvoice(client, {
        partnerId: ctx.customerId,
        notes: `${tag} - خدمات تقنية واستشارات`,
        lines: [
          {
            itemId: svcItem.id,
            uomId: ctx.uomHrId,
            description: `${tag} - خدمات تقنية`,
            qty: '1.000000',
            unitPrice: '2000.0000',
            taxId: ctx.vat15Id,
          },
        ],
      });

      expect(inv.qrPayload).toBeTruthy();
      const decoded = qr.decodeZatcaTlvQr(String(inv.qrPayload));
      expect(decoded[2]).toBe(FIXTURE_COMPANY.vatNumber);
      expect(Number(decoded[4])).toBeCloseTo(2300, 2);
      expect(Number(decoded[5])).toBeCloseTo(300, 2);

      const printRes = await client.post('/printing/preview', {
        locale: 'ar',
        docType: 'SALES_INVOICE',
        docNumber: inv.docNumber,
        sellerName: FIXTURE_COMPANY.nameAr,
        vatNumber: FIXTURE_COMPANY.vatNumber,
        timestampIso: '2026-11-29T10:30:00Z',
        totalWithVat: '2300.00',
        vatTotal: '300.00',
      });
      assertStatus(printRes, [200, 201], 'Render Arabic RTL print preview');
      expect(printRes.rawText).toMatch(/dir=["']rtl["']/i);
      expect(printRes.rawText).toMatch(/فاتورة ضريبية|الرقم الضريبي/);
      expect(printRes.rawText).toMatch(/@media\s+print/i);
      expect(printRes.rawText).toMatch(/data:image\/(png|svg\+xml);base64,|data-qr-tlv=/i);
      expect(printRes.rawText).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    });
  });
});
