import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  hasSharedPackage,
  loadSharedModule,
  shouldRunLiveApi,
} from '../helpers/env.js';
import {
  FIXTURE_COMPANY,
  FIXTURE_QR_CASES,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';

interface MoneyModule {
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
  ) => { subtotal: string; taxTotal: string; grandTotal: string };
}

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

interface I18nModule {
  getDirection: (locale: 'en' | 'ar') => 'ltr' | 'rtl';
  getDictionary: (locale: 'en' | 'ar') => {
    print: Record<string, string>;
  };
}

async function resolveByCode(
  client: ErpApiClient,
  route: string,
  codeField: string,
  code: string,
): Promise<{ id: string }> {
  const res = await client.get(route);
  assertStatus(res, 200, `GET ${route}`);
  const payload = unwrapData<unknown>(res);
  const rows = Array.isArray(payload)
    ? (payload as Array<Record<string, unknown>>)
    : ((payload as { items?: Array<Record<string, unknown>> }).items ?? []);
  const row = rows.find((r) => r[codeField] === code) ?? rows[0];
  if (!row || typeof row.id !== 'string') {
    throw new Error(`Unable to resolve ${code} from ${route}`);
  }
  return { id: row.id };
}

describe('Tier 3 Pairwise (05): Bilingual Print × ZATCA TLV QR × Sales Invoice × Decimal Math', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
    'Deterministic ZATCA TLV & EN/AR Print Symmetry',
    () => {
      it('verifies ZATCA TLV Base64 UTF-8 QR round-trip parity with Decimal invoice totals and EN/AR print dictionary symmetry', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        const qr = await loadSharedModule<QrModule>('einvoice-qr');
        const i18n = await loadSharedModule<I18nModule>('i18n');

        const line = money.calculateLineAmounts({
          qty: '2.000000',
          unitPrice: '1000.0000',
          discountAmount: '0.0000',
          taxRatePercent: '15.000000',
        });
        const totals = money.calculateDocumentTotals([line]);
        expect(totals.subtotal).toBe('2000.0000');
        expect(totals.taxTotal).toBe('300.0000');
        expect(totals.grandTotal).toBe('2300.0000');

        const arSample = FIXTURE_QR_CASES.arabicInvoice;
        const b64 = qr.encodeZatcaTlvQr({
          sellerName: arSample.sellerName,
          vatNumber: arSample.vatNumber,
          timestampIso: arSample.timestamp,
          totalWithVat: '2300.00',
          vatTotal: '300.00',
        });
        const buf = Buffer.from(b64, 'base64');
        expect(buf[0]).toBe(1);
        expect(buf[1]).toBe(Buffer.byteLength(arSample.sellerName, 'utf8'));

        const decoded = qr.decodeZatcaTlvQr(b64);
        expect(decoded[1]).toBe(arSample.sellerName);
        expect(Number(decoded[4])).toBe(Number(totals.grandTotal));
        expect(Number(decoded[5])).toBe(Number(totals.taxTotal));

        expect(i18n.getDirection('en')).toBe('ltr');
        expect(i18n.getDirection('ar')).toBe('rtl');
        const enPrint = Object.keys(i18n.getDictionary('en').print).sort();
        const arPrint = Object.keys(i18n.getDictionary('ar').print).sort();
        expect(enPrint).toEqual(arPrint);
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi())('Live Invoice QR & Bilingual Print Integration', () => {
    it('posts a Sales Invoice, verifies persisted TLV QR payload, and renders both EN (dir="ltr") and AR (dir="rtl") printable HTML with @media print', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const qr = await loadSharedModule<QrModule>('einvoice-qr');
      const tag = runTag('PRT');

      const partner = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');
      const svcItem = await resolveByCode(client, '/master-data/items', 'sku', 'ITEM-003');
      const uom = await resolveByCode(client, '/master-data/uoms', 'code', 'HR');
      const tax = await resolveByCode(client, '/accounting/tax-rates', 'code', 'VAT15');

      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: partner.id,
        docDate: '2026-11-29',
        notes: `Bilingual print ${tag}`,
        lines: [{ itemId: svcItem.id, uomId: uom.id, qty: '2.000000', unitPrice: '400.0000', taxId: tax.id }],
      });
      assertStatus(invRes, [200, 201], 'Create service Sales Invoice');
      const inv = unwrapData<{ id: string }>(invRes);

      const subRes = await client.post(`/sales/documents/${inv.id}/submit`, {});
      assertStatus(subRes, [200, 201], 'Submit service Sales Invoice');
      if (unwrapData<{ status?: string }>(subRes).status === 'PENDING_APPROVAL') {
        assertStatus(
          await client.post(`/sales/documents/${inv.id}/approve`, {}),
          [200, 201],
          'Approve service Sales Invoice',
        );
      }
      const postRes = await client.post(`/sales/documents/${inv.id}/post`, {});
      assertStatus(postRes, [200, 201], 'Post service Sales Invoice');
      const posted = unwrapData<{ qrPayload?: string; grandTotal: string; taxTotal: string }>(postRes);
      expect(posted.qrPayload).toBeTruthy();

      const decoded = qr.decodeZatcaTlvQr(posted.qrPayload!);
      expect(decoded[2]).toBe(FIXTURE_COMPANY.vatNumber);
      expect(Number(decoded[4])).toBeCloseTo(Number(posted.grandTotal), 2);
      expect(Number(decoded[5])).toBeCloseTo(Number(posted.taxTotal), 2);

      const enHtml = await client.get(`/printing/sales-invoices/${inv.id}?locale=en`);
      assertStatus(enHtml, 200, 'Render EN invoice print HTML');
      expect(enHtml.rawText).toMatch(/dir=["']ltr["']/i);
      expect(enHtml.rawText).toMatch(/@media\s+print/i);
      expect(enHtml.rawText).toMatch(/data:image\/(png|svg\+xml);base64,|data-qr-tlv=/i);

      const arHtml = await client.get(`/printing/sales-invoices/${inv.id}?locale=ar`);
      assertStatus(arHtml, 200, 'Render AR invoice print HTML');
      expect(arHtml.rawText).toMatch(/dir=["']rtl["']/i);
      expect(arHtml.rawText).toMatch(/[\u0600-\u06FF]/);
      expect(arHtml.rawText).toMatch(/@media\s+print/i);
    });

    it('withholds final QR on DRAFT invoice and HTML-escapes XSS characters in bilingual print output without external font CDNs', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );

      const partner = await resolveByCode(client, '/master-data/partners', 'code', 'CUST-001');
      const svcItem = await resolveByCode(client, '/master-data/items', 'sku', 'ITEM-003');
      const uom = await resolveByCode(client, '/master-data/uoms', 'code', 'HR');

      const draftRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: partner.id,
        docDate: '2026-11-29',
        notes: '<script>alert("xss")</script>',
        lines: [{ itemId: svcItem.id, uomId: uom.id, qty: '1.000000', unitPrice: '400.0000' }],
      });
      assertStatus(draftRes, [200, 201], 'Create DRAFT invoice with XSS payload in notes');
      const draft = unwrapData<{ id: string; docNumber: string; qrPayload?: string | null }>(draftRes);
      expect(draft.qrPayload ?? null).toBeNull();

      const previewRes = await client.post('/printing/preview', {
        locale: 'ar',
        docType: 'SALES_INVOICE',
        docNumber: draft.docNumber,
        sellerName: FIXTURE_COMPANY.nameAr,
        vatNumber: FIXTURE_COMPANY.vatNumber,
        timestampIso: '2026-11-29T10:30:00Z',
        totalWithVat: '400.00',
        vatTotal: '0.00',
        notes: '<script>alert("xss")</script>',
      });
      assertStatus(previewRes, [200, 201], 'Render print preview with XSS check');
      expect(previewRes.rawText).not.toContain('<script>alert("xss")</script>');
      expect(previewRes.rawText).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/i);
    });
  });
});
