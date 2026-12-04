import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { FIXTURE_QR_CASES, SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';

function toPrintPreviewPayload(
  sample: (typeof FIXTURE_QR_CASES)['asciiInvoice'] | (typeof FIXTURE_QR_CASES)['arabicInvoice'],
) {
  return {
    sellerName: sample.sellerName,
    vatNumber: sample.vatNumber,
    timestampIso: sample.timestamp,
    totalWithVat: sample.invoiceTotal,
    vatTotal: sample.vatTotal,
  };
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F15): modules/core/printing Bilingual LTR/RTL & TLV QR — Happy Path',
  () => {
    it('renders English printable HTML document with dir="ltr" and zero external Google fonts', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00001',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      assertStatus(res, [200, 201], 'POST /printing/preview (en)');
      expect(res.rawText).toMatch(/dir=["']ltr["']/i);
      expect(res.rawText).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    });

    it('renders Arabic printable HTML document with dir="rtl" and Arabic headings', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'ar',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00002',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.arabicInvoice),
      });
      assertStatus(res, [200, 201], 'POST /printing/preview (ar)');
      expect(res.rawText).toMatch(/dir=["']rtl["']/i);
      expect(res.rawText).toMatch(/[\u0600-\u06FF]/);
    });

    it('embeds valid ZATCA TLV Base64 QR code inside printable output', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00003',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      assertStatus(res, [200, 201], 'Print preview QR verification');
      expect(res.rawText).toMatch(/data:image\/(png|svg\+xml);base64,|data-qr-tlv=/i);
    });

    it('includes company/branch header and formatted document number in rendered output', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00004',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      assertStatus(res, [200, 201], 'Print header verification');
      expect(res.rawText).toContain('SINV-RYD-2026-00004');
      expect(res.rawText).toContain(FIXTURE_QR_CASES.asciiInvoice.sellerName);
    });

    it('includes @media print styling rules for browser print-to-PDF readiness', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00005',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      assertStatus(res, [200, 201], 'Print CSS @media print check');
      expect(res.rawText).toMatch(/@media\s+print/i);
    });
  },
);
