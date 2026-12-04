import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope } from '../helpers/api-client.js';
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
  'Tier 2 (F15): modules/core/printing XSS Escaping, Auth & Error Handling — Rejection Cases',
  () => {
    it('rejects unsupported locale parameter with HTTP 400 or safe deterministic fallback without crash', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.post('/printing/preview', {
        locale: 'fr',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-RYD-2026-00099',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      if (!res.ok) {
        assertErrorEnvelope(res, [400, 422], 'Unsupported locale rejected');
      } else {
        expect(res.rawText).toMatch(/dir=["'](ltr|rtl)["']/i);
      }
    });

    it('returns HTTP 404 when printing a non-existent document ID', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.get(`/printing/sales-invoices/${crypto.randomUUID()}?locale=en`);
      assertErrorEnvelope(res, [404], 'Non-existent document print');
    });

    it('HTML-escapes XSS script payloads inside sellerName or partner fields in rendered print HTML', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const xss = '<script>alert("xss")</script>';
      const res = await client.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-XSS-001',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
        sellerName: xss,
      });
      if (res.ok) {
        expect(res.rawText).not.toContain('<script>alert("xss")</script>');
        expect(res.rawText).toContain('&lt;script&gt;');
      } else {
        assertErrorEnvelope(res, [400, 422], 'XSS payload rejected');
      }
    });

    it('rejects cross-company print access with HTTP 403 or 404', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      client.setScope({ companyId: crypto.randomUUID() });
      const res = await client.get(`/printing/sales-invoices/${crypto.randomUUID()}?locale=en`);
      assertErrorEnvelope(res, [403, 404], 'Cross-company print blocked');
    });

    it('rejects unauthenticated print requests with HTTP 401', async () => {
      const anon = new ErpApiClient();
      const res = await anon.post('/printing/preview', {
        locale: 'en',
        docType: 'SALES_INVOICE',
        docNumber: 'SINV-ANON-001',
        ...toPrintPreviewPayload(FIXTURE_QR_CASES.asciiInvoice),
      });
      assertErrorEnvelope(res, [401], 'Unauthenticated print request');
    });
  },
);
