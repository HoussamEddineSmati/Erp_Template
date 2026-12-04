import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import {
  REQUIRE_M1,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
  shouldRunLiveDb,
} from '../helpers/env.js';
import {
  FIXTURE_COMPANY,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';
import {
  createAndPostGrn,
  createAndPostSalesInvoice,
  createStockItem,
  loginFinanceClient,
  resolveSeededContext,
  submitApprovePostDoc,
  withPgClient,
} from './_scenario-helpers.js';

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
    statuses: Record<string, string>;
  };
}

describe('Tier 4 Scenario S01: Saudi/MENA Bilingual Multi-Branch Monthly Commercial Cycle', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S01 Bilingual Invoice, TLV QR & i18n Contract',
    () => {
      it('computes 2-line Saudi 15% VAT invoice totals, verifies UTF-8 ZATCA TLV QR round-trip, and confirms EN/AR RTL dictionary parity', async () => {
        const money = await loadSharedModule<MoneyModule>('money');
        const qr = await loadSharedModule<QrModule>('einvoice-qr');
        const i18n = await loadSharedModule<I18nModule>('i18n');

        const line1 = money.calculateLineAmounts({
          qty: '3.000000',
          unitPrice: '3500.0000',
          taxRatePercent: '15.000000',
        });
        const line2 = money.calculateLineAmounts({
          qty: '2.000000',
          unitPrice: '400.0000',
          taxRatePercent: '15.000000',
        });
        const totals = money.calculateDocumentTotals([line1, line2]);
        expect(totals.subtotal).toBe('11300.0000');
        expect(totals.taxTotal).toBe('1695.0000');
        expect(totals.grandTotal).toBe('12995.0000');

        const payload = qr.encodeZatcaTlvQr({
          sellerName: FIXTURE_COMPANY.nameAr,
          vatNumber: FIXTURE_COMPANY.vatNumber,
          timestampIso: '2026-11-29T10:30:00Z',
          totalWithVat: totals.grandTotal,
          vatTotal: totals.taxTotal,
        });
        const decoded = qr.decodeZatcaTlvQr(payload);
        expect(decoded[1]).toBe(FIXTURE_COMPANY.nameAr);
        expect(decoded[2]).toBe(FIXTURE_COMPANY.vatNumber);
        expect(decoded[4]).toBe('12995.0000');
        expect(decoded[5]).toBe('1695.0000');

        expect(i18n.getDirection('en')).toBe('ltr');
        expect(i18n.getDirection('ar')).toBe('rtl');
        const en = i18n.getDictionary('en');
        const ar = i18n.getDictionary('ar');
        expect(Object.keys(en.print).sort()).toEqual(Object.keys(ar.print).sort());
        expect(Object.keys(en.statuses).sort()).toEqual(Object.keys(ar.statuses).sort());
      });
    },
  );

  describe.skipIf(!shouldRunLiveApi() || !shouldRunLiveDb())(
    'Live S01 Multi-Branch Monthly Cycle (RYD + JED + Trial Balance + PostgreSQL)',
    () => {
      it('executes RYD & JED P2P/O2C cycle with branch-isolated sequences, ZATCA TLV QR, bilingual print, and balanced Trial Balance', async () => {
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login',
        );
        const finClient = await loginFinanceClient();
        const qr = await loadSharedModule<QrModule>('einvoice-qr');
        const ctx = await resolveSeededContext(client);
        const tag = runTag('S01');
        const item = await createStockItem(client, ctx, tag, {
          standardCost: '2000.0000',
          salePrice: '3500.0000',
        });

        // RYD Branch Cycle
        client.setScope({ branchId: ctx.branchRydId });
        const poRes = await client.post('/purchasing/documents', {
          branchId: ctx.branchRydId,
          docType: 'ORDER',
          partnerId: ctx.supplierId,
          warehouseId: ctx.whRydId,
          docDate: '2026-11-29',
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '2000.0000', taxId: ctx.vat15Id }],
        });
        assertStatus(poRes, [200, 201], 'Create RYD PO');
        const po = unwrapData<{ id: string }>(poRes);
        await submitApprovePostDoc(
          client,
          '/purchasing/documents',
          po.id,
          'Finance Manager PO approval',
          finClient,
        );

        const grnRyd = await createAndPostGrn(client, {
          branchId: ctx.branchRydId,
          sourceDocumentId: po.id,
          partnerId: ctx.supplierId,
          warehouseId: ctx.whRydId,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '2000.0000', taxId: ctx.vat15Id }],
        });

        const billRes = await client.post('/purchasing/documents', {
          branchId: ctx.branchRydId,
          docType: 'BILL',
          sourceDocumentId: String(grnRyd.id),
          supplierInvoiceNo: `SUP-${tag}`,
          partnerId: ctx.supplierId,
          warehouseId: ctx.whRydId,
          docDate: '2026-11-29',
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '10.000000', unitPrice: '2000.0000', taxId: ctx.vat15Id }],
        });
        assertStatus(billRes, [200, 201], 'Create RYD Supplier Bill');
        await submitApprovePostDoc(client, '/purchasing/documents', unwrapData<{ id: string }>(billRes).id);

        const dnRydRes = await client.post('/sales/documents', {
          branchId: ctx.branchRydId,
          docType: 'DELIVERY',
          partnerId: ctx.customerId,
          warehouseId: ctx.whRydId,
          docDate: '2026-11-29',
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '3500.0000', taxId: ctx.vat15Id }],
        });
        assertStatus(dnRydRes, [200, 201], 'Create RYD Delivery');
        const dnRyd = unwrapData<{ id: string }>(dnRydRes);
        await submitApprovePostDoc(client, '/sales/documents', dnRyd.id);

        const invRyd = await createAndPostSalesInvoice(client, {
          branchId: ctx.branchRydId,
          sourceDocumentId: dnRyd.id,
          partnerId: ctx.customerId,
          warehouseId: ctx.whRydId,
          approverClient: finClient,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '4.000000', unitPrice: '3500.0000', taxId: ctx.vat15Id }],
        });
        expect(String(invRyd.docNumber)).toMatch(/^SINV-RYD-2026-\d{5}$/);
        expect(String(invRyd.grandTotal)).toBe('16100.0000');

        const decodedRyd = qr.decodeZatcaTlvQr(String(invRyd.qrPayload));
        expect(decodedRyd[2]).toBe(FIXTURE_COMPANY.vatNumber);
        expect(Number(decodedRyd[4])).toBeCloseTo(16100, 2);

        const enPrint = await client.post('/printing/preview', {
          locale: 'en',
          docType: 'SALES_INVOICE',
          docNumber: invRyd.docNumber,
          sellerName: FIXTURE_COMPANY.nameEn,
          vatNumber: FIXTURE_COMPANY.vatNumber,
          timestampIso: '2026-11-29T10:30:00Z',
          totalWithVat: '16100.00',
          vatTotal: '2100.00',
        });
        assertStatus(enPrint, [200, 201], 'EN print preview');
        expect(enPrint.rawText).toMatch(/dir=["']ltr["']/i);

        const arPrint = await client.post('/printing/preview', {
          locale: 'ar',
          docType: 'SALES_INVOICE',
          docNumber: invRyd.docNumber,
          sellerName: FIXTURE_COMPANY.nameAr,
          vatNumber: FIXTURE_COMPANY.vatNumber,
          timestampIso: '2026-11-29T10:30:00Z',
          totalWithVat: '16100.00',
          vatTotal: '2100.00',
        });
        assertStatus(arPrint, [200, 201], 'AR print preview');
        expect(arPrint.rawText).toMatch(/dir=["']rtl["']/i);
        expect(arPrint.rawText).toMatch(/[\u0600-\u06FF]/);

        // JED Branch Cycle
        client.setScope({ branchId: ctx.branchJedId });
        await createAndPostGrn(client, {
          branchId: ctx.branchJedId,
          partnerId: ctx.supplierId,
          warehouseId: ctx.whJedId,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '5.000000', unitPrice: '2000.0000', taxId: ctx.vat15Id }],
        });
        const dnJedRes = await client.post('/sales/documents', {
          branchId: ctx.branchJedId,
          docType: 'DELIVERY',
          partnerId: ctx.customerId,
          warehouseId: ctx.whJedId,
          docDate: '2026-11-29',
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '2.000000', unitPrice: '3500.0000', taxId: ctx.vat15Id }],
        });
        assertStatus(dnJedRes, [200, 201], 'Create JED Delivery');
        const dnJed = unwrapData<{ id: string }>(dnJedRes);
        await submitApprovePostDoc(client, '/sales/documents', dnJed.id);

        const invJed = await createAndPostSalesInvoice(client, {
          branchId: ctx.branchJedId,
          sourceDocumentId: dnJed.id,
          partnerId: ctx.customerId,
          warehouseId: ctx.whJedId,
          lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: '2.000000', unitPrice: '3500.0000', taxId: ctx.vat15Id }],
        });
        expect(String(invJed.docNumber)).toMatch(/^SINV-JED-2026-\d{5}$/);

        const tbRes = await client.get('/accounting/reports/trial-balance?from=2026-11-01&to=2026-11-30');
        assertStatus(tbRes, 200, 'Trial Balance after monthly cycle');
        const tbText = tbRes.rawText;
        for (const code of ['1120', '1130', '1140', '2110', '2130', '4110', '5110']) {
          expect(tbText).toContain(code);
        }

        await withPgClient(async (pg) => {
          const jeCheck = await pg.query<{ id: string; total_debit: string; total_credit: string }>(
            `SELECT id, total_debit::text, total_credit::text FROM journal_entries WHERE id IN ($1, $2)`,
            [invRyd.journalEntryId, invJed.journalEntryId],
          );
          expect(jeCheck.rows.length).toBe(2);
          for (const r of jeCheck.rows) {
            expect(r.total_debit).toBe(r.total_credit);
          }

          const sbCheck = await pg.query<{ warehouse_id: string; qty_on_hand: string }>(
            `SELECT warehouse_id, qty_on_hand::text FROM stock_balances WHERE item_id = $1`,
            [item.id],
          );
          const rydBal = sbCheck.rows.find((r) => r.warehouse_id === ctx.whRydId);
          const jedBal = sbCheck.rows.find((r) => r.warehouse_id === ctx.whJedId);
          expect(rydBal?.qty_on_hand).toBe('6.000000');
          expect(jedBal?.qty_on_hand).toBe('3.000000');
        });
      });
    },
  );
});
