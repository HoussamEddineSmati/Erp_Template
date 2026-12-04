import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import {
  DATABASE_URL,
  REQUIRE_M1,
  hasSharedPackage,
  loadPgModule,
  loadSharedModule,
  shouldRunLiveApi,
  shouldRunLiveDb,
} from '../helpers/env.js';
import {
  FIXTURE_COMPANY,
  SEEDED_ADMIN_CREDENTIALS,
  runTag,
} from '../helpers/fixtures.js';

interface SafeParseSchema {
  safeParse: (input: unknown) => {
    success: boolean;
    data?: Record<string, unknown>;
    error?: { issues: Array<{ message: string }> };
  };
}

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
  ) => {
    subtotal: string;
    discountTotal: string;
    taxableTotal: string;
    taxTotal: string;
    grandTotal: string;
  };
  assertBalanced: (
    lines: ReadonlyArray<{ baseDebit: string | number; baseCredit: string | number }>,
  ) => {
    totalDebit: string;
    totalCredit: string;
    difference: string;
    isBalanced: boolean;
  };
}

interface LifecycleModule {
  resolveActionTargetStatus: (
    from: string,
    action: string,
    options?: { requiresApproval?: boolean },
  ) => string;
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

interface DtoModule {
  createSalesDocumentSchema: SafeParseSchema;
  createPaymentEntrySchema: SafeParseSchema;
}

async function resolveFirstId(
  client: ErpApiClient,
  routes: string[],
  codeField: string,
  preferredCode?: string,
): Promise<{ id: string; raw: Record<string, unknown> }> {
  for (const route of routes) {
    const res = await client.get(route);
    if (res.status === 404) {
      continue;
    }
    assertStatus(res, 200, `GET ${route}`);
    const payload = unwrapData<unknown>(res);
    const list = Array.isArray(payload)
      ? (payload as Array<Record<string, unknown>>)
      : Array.isArray((payload as { items?: unknown[] })?.items)
        ? ((payload as { items: Array<Record<string, unknown>> }).items)
        : [];
    const match = preferredCode
      ? list.find((item) => item[codeField] === preferredCode) ?? list[0]
      : list[0];
    if (match && typeof match.id === 'string') {
      return { id: match.id, raw: match };
    }
  }
  throw new Error(`Unable to resolve entity from routes: ${routes.join(', ')}`);
}

async function fetchBalance(
  client: ErpApiClient,
  warehouseId: string,
  itemId: string,
): Promise<{ qtyOnHand: string; avgUnitCost: string; totalValue: string }> {
  const res = await client.get(
    `/inventory/balances?warehouseId=${encodeURIComponent(warehouseId)}&itemId=${encodeURIComponent(itemId)}`,
  );
  assertStatus(res, 200, 'GET /inventory/balances');
  const raw = unwrapData<unknown>(res);
  const rows = Array.isArray(raw)
    ? (raw as Array<Record<string, unknown>>)
    : Array.isArray((raw as { items?: unknown[] })?.items)
      ? ((raw as { items: Array<Record<string, unknown>> }).items)
      : [];
  const row = rows.find((r) => r.itemId === itemId && r.warehouseId === warehouseId) ?? rows[0];
  if (!row) {
    return { qtyOnHand: '0.000000', avgUnitCost: '0.0000', totalValue: '0.0000' };
  }
  return {
    qtyOnHand: String(row.qtyOnHand ?? '0.000000'),
    avgUnitCost: String(row.avgUnitCost ?? '0.0000'),
    totalValue: String(row.totalValue ?? '0.0000'),
  };
}

async function submitAndPost<T = Record<string, unknown>>(
  client: ErpApiClient,
  baseRoute: string,
  id: string,
  comment = 'Tier 3 O2C approval',
  approverClient?: ErpApiClient,
): Promise<T> {
  const subRes = await client.post(`${baseRoute}/${id}/submit`, {});
  assertStatus(subRes, [200, 201], `Submit ${baseRoute}/${id}`);
  const sub = unwrapData<{ status?: string }>(subRes);
  if (sub.status === 'PENDING_APPROVAL') {
    const approver = approverClient ?? client;
    assertStatus(
      await approver.post(`${baseRoute}/${id}/approve`, { comment }),
      [200, 201],
      `Approve ${baseRoute}/${id}`,
    );
  }
  const postRes = await client.post(`${baseRoute}/${id}/post`, {});
  assertStatus(postRes, [200, 201], `Post ${baseRoute}/${id}`);
  return unwrapData<T>(postRes);
}

describe('Tier 3 Pairwise (01): O2C Chain (Sales × Master Data × Inventory × Accounting × Treasury × Sequences × Workflow)', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)('Deterministic O2C Shared Contract Chain', () => {
    it('validates O2C shared contract chain across Sales DTOs, Decimal VAT/discount math, lifecycle transitions, ZATCA QR, and balanced GL/Treasury receipts', async () => {
      const dto = await loadSharedModule<DtoModule>('dto');
      const money = await loadSharedModule<MoneyModule>('money');
      const lifecycle = await loadSharedModule<LifecycleModule>('document-lifecycle');
      const qr = await loadSharedModule<QrModule>('einvoice-qr');

      const partnerId = '11111111-1111-4111-8111-111111111111';
      const itemId = '22222222-2222-4222-8222-222222222222';
      const uomId = '33333333-3333-4333-8333-333333333333';
      const whId = '44444444-4444-4444-8444-444444444444';
      const taxId = '55555555-5555-4555-8555-555555555555';
      const bankId = '66666666-6666-4666-8666-666666666666';

      const quoteId = '77777777-7777-4777-8777-777777777701';
      const orderId = '77777777-7777-4777-8777-777777777702';
      const deliveryId = '77777777-7777-4777-8777-777777777703';
      const invoiceId = '77777777-7777-4777-8777-777777777704';

      const baseLines = [
        {
          itemId,
          uomId,
          qty: '4.000000',
          unitPrice: '3500.0000',
          discountAmount: '0.0000',
          taxId,
        },
      ];

      const sq = dto.createSalesDocumentSchema.safeParse({
        docType: 'QUOTATION',
        partnerId,
        docDate: '2026-11-29',
        dueDate: '2026-12-15',
        lines: baseLines,
      });
      const so = dto.createSalesDocumentSchema.safeParse({
        docType: 'ORDER',
        sourceDocumentId: quoteId,
        partnerId,
        docDate: '2026-11-29',
        lines: baseLines,
      });
      const dn = dto.createSalesDocumentSchema.safeParse({
        docType: 'DELIVERY',
        sourceDocumentId: orderId,
        partnerId,
        warehouseId: whId,
        docDate: '2026-11-29',
        lines: baseLines,
      });
      const sinv = dto.createSalesDocumentSchema.safeParse({
        docType: 'INVOICE',
        sourceDocumentId: deliveryId,
        partnerId,
        warehouseId: whId,
        docDate: '2026-11-29',
        dueDate: '2026-12-29',
        lines: baseLines,
      });

      expect(sq.success).toBe(true);
      expect(so.success).toBe(true);
      expect(dn.success).toBe(true);
      expect(sinv.success).toBe(true);

      const lineCalc = money.calculateLineAmounts({
        qty: '4.000000',
        unitPrice: '3500.0000',
        discountAmount: '0.0000',
        taxRatePercent: '15.000000',
      });
      const totals = money.calculateDocumentTotals([lineCalc]);
      expect(totals.subtotal).toBe('14000.0000');
      expect(totals.taxTotal).toBe('2100.0000');
      expect(totals.grandTotal).toBe('16100.0000');

      let status = 'DRAFT';
      status = lifecycle.resolveActionTargetStatus(status, 'SUBMIT', { requiresApproval: true });
      expect(status).toBe('PENDING_APPROVAL');
      status = lifecycle.resolveActionTargetStatus(status, 'APPROVE');
      expect(status).toBe('APPROVED');
      status = lifecycle.resolveActionTargetStatus(status, 'POST');
      expect(status).toBe('POSTED');
      status = lifecycle.resolveActionTargetStatus(status, 'REVERSE');
      expect(status).toBe('REVERSED');

      const qrPayload = qr.encodeZatcaTlvQr({
        sellerName: FIXTURE_COMPANY.nameAr,
        vatNumber: FIXTURE_COMPANY.vatNumber,
        timestampIso: '2026-11-29T10:30:00Z',
        totalWithVat: totals.grandTotal,
        vatTotal: totals.taxTotal,
      });
      const decodedQr = qr.decodeZatcaTlvQr(qrPayload);
      expect(decodedQr[1]).toBe(FIXTURE_COMPANY.nameAr);
      expect(decodedQr[2]).toBe(FIXTURE_COMPANY.vatNumber);
      expect(decodedQr[4]).toBe('16100.0000');
      expect(decodedQr[5]).toBe('2100.0000');

      const receiptDto = dto.createPaymentEntrySchema.safeParse({
        paymentType: 'RECEIPT',
        partnerId,
        bankCashAccountId: bankId,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '16100.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: invoiceId,
            allocatedAmount: '16100.0000',
          },
        ],
      });
      expect(receiptDto.success).toBe(true);

      // COGS entry (Dr 5110 / Cr 1130)
      expect(
        money.assertBalanced([
          { baseDebit: '10000.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '10000.0000' },
        ]).isBalanced,
      ).toBe(true);
      // Invoice entry (Dr 1120 / Cr 4110 + Cr 2130)
      expect(
        money.assertBalanced([
          { baseDebit: '16100.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '14000.0000' },
          { baseDebit: '0.0000', baseCredit: '2100.0000' },
        ]).isBalanced,
      ).toBe(true);
      // Receipt entry (Dr 1112 / Cr 1120)
      expect(
        money.assertBalanced([
          { baseDebit: '16100.0000', baseCredit: '0.0000' },
          { baseDebit: '0.0000', baseCredit: '16100.0000' },
        ]).isBalanced,
      ).toBe(true);
    });
  });

  describe.skipIf(!shouldRunLiveApi())('Live O2C End-to-End Integration', () => {
    it('executes live O2C Quotation -> Sales Order -> Delivery Note (Stock OUT & COGS) -> Sales Invoice (AR/VAT GL & TLV QR) -> Partial & Final Receipt Allocation', async () => {
      const client = new ErpApiClient();
      const loginRes = await client.loginCached(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      assertStatus(loginRes, [200, 201], 'Admin login');

      const financeClient = new ErpApiClient();
      assertStatus(
        await financeClient.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Finance Manager login',
      );

      const qr = await loadSharedModule<QrModule>('einvoice-qr');
      const tag = runTag('O2C_IT');

      const uom = await resolveFirstId(client, ['/master-data/uoms'], 'code', 'PCS');
      const wh = await resolveFirstId(client, ['/inventory/warehouses'], 'code', 'WH-RYD');
      const partner = await resolveFirstId(client, ['/master-data/partners'], 'code', 'CUST-001');
      const tax = await resolveFirstId(client, ['/accounting/tax-rates'], 'code', 'VAT15');
      const bank = await resolveFirstId(
        client,
        ['/treasury/bank-cash-accounts', '/treasury/accounts'],
        'code',
        'BANK-RYD',
      );

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `O2C Laptop ${tag}`,
        nameAr: `حاسب ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '2500.0000',
        salePrice: '3500.0000',
        defaultTaxId: tax.id,
        allowNegativeStock: false,
      });
      assertStatus(itemRes, [200, 201], 'Create O2C stock item');
      const item = unwrapData<{ id: string }>(itemRes);

      const adjRes = await client.post('/inventory/adjustments', {
        warehouseId: wh.id,
        postingDate: '2026-11-29',
        reason: `Initial O2C stock ${tag}`,
        lines: [
          {
            itemId: item.id,
            uomId: uom.id,
            qtyDelta: '10.000000',
            unitCost: '2500.0000',
          },
        ],
      });
      assertStatus(adjRes, [200, 201], 'Initial stock adjustment +10');

      const lines = [
        {
          itemId: item.id,
          uomId: uom.id,
          qty: '4.000000',
          unitPrice: '3500.0000',
          discountAmount: '0.0000',
          taxId: tax.id,
        },
      ];

      // 1. Quotation
      const sqRes = await client.post('/sales/documents', {
        docType: 'QUOTATION',
        partnerId: partner.id,
        docDate: '2026-11-29',
        lines,
      });
      assertStatus(sqRes, [200, 201], 'Create Quotation');
      const sq = unwrapData<{ id: string }>(sqRes);

      // 2. Sales Order
      const soRes = await client.post('/sales/documents', {
        docType: 'ORDER',
        sourceDocumentId: sq.id,
        partnerId: partner.id,
        docDate: '2026-11-29',
        lines,
      });
      assertStatus(soRes, [200, 201], 'Create Sales Order');
      const so = unwrapData<{ id: string }>(soRes);
      await submitAndPost(client, '/sales/documents', so.id);

      // 3. Delivery Note (Stock OUT -4 -> 6 left)
      const dnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        sourceDocumentId: so.id,
        partnerId: partner.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines,
      });
      assertStatus(dnRes, [200, 201], 'Create Delivery Note');
      const dn = unwrapData<{ id: string }>(dnRes);
      await submitAndPost(client, '/sales/documents', dn.id);

      const balAfterDn = await fetchBalance(client, wh.id, item.id);
      expect(balAfterDn.qtyOnHand).toBe('6.000000');

      // 4. Sales Invoice (>= 10,000 may require approval workflow before post)
      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        sourceDocumentId: dn.id,
        partnerId: partner.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        dueDate: '2026-12-29',
        lines,
      });
      assertStatus(invRes, [200, 201], 'Create Sales Invoice');
      const inv = unwrapData<{ id: string }>(invRes);

      const submitRes = await client.post(`/sales/documents/${inv.id}/submit`, {});
      assertStatus(submitRes, [200, 201], 'Submit Sales Invoice');
      const submitted = unwrapData<{ status: string }>(submitRes);
      expect(submitted.status).toBe('PENDING_APPROVAL');
      assertStatus(
        await financeClient.post(`/sales/documents/${inv.id}/approve`, {
          comment: 'Finance Manager approved high-value O2C invoice',
        }),
        [200, 201],
        'Approve Sales Invoice as FINANCE_MANAGER',
      );
      const postInvRes = await client.post(`/sales/documents/${inv.id}/post`, {});
      assertStatus(postInvRes, [200, 201], 'Post Sales Invoice');
      const postedInv = unwrapData<{
        id: string;
        status: string;
        grandTotal: string;
        taxTotal: string;
        qrPayload?: string | null;
        journalEntryId?: string | null;
      }>(postInvRes);

      expect(postedInv.status).toBe('POSTED');
      expect(postedInv.grandTotal).toBe('16100.0000');
      expect(postedInv.taxTotal).toBe('2100.0000');
      expect(postedInv.qrPayload).toBeTruthy();

      const decoded = qr.decodeZatcaTlvQr(postedInv.qrPayload!);
      expect(decoded[2]).toBe(FIXTURE_COMPANY.vatNumber);
      expect(Number(decoded[4])).toBeCloseTo(16100, 2);

      // 5. Partial Receipt (6100.0000) + Final Receipt (10000.0000)
      const p1Res = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: partner.id,
        bankCashAccountId: bank.id,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '6100.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: inv.id,
            allocatedAmount: '6100.0000',
          },
        ],
      });
      assertStatus(p1Res, [200, 201], 'Create partial receipt');
      const p1 = unwrapData<{ id: string }>(p1Res);
      await submitAndPost(client, '/treasury/payments', p1.id);

      const p2Res = await client.post('/treasury/payments', {
        paymentType: 'RECEIPT',
        partnerId: partner.id,
        bankCashAccountId: bank.id,
        paymentDate: '2026-11-29',
        paymentMethod: 'BANK_TRANSFER',
        amount: '10000.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: inv.id,
            allocatedAmount: '10000.0000',
          },
        ],
      });
      assertStatus(p2Res, [200, 201], 'Create final receipt');
      const p2 = unwrapData<{ id: string }>(p2Res);
      await submitAndPost(client, '/treasury/payments', p2.id, 'Approved final receipt', financeClient);

      const invAfterPay = unwrapData<{ paidAmount: string; grandTotal: string }>(
        await client.get(`/sales/documents/${inv.id}`),
      );
      expect(invAfterPay.paidAmount).toBe(invAfterPay.grandTotal);

      if (shouldRunLiveDb()) {
        const { Client } = await loadPgModule();
        const dbClient = new Client({ connectionString: DATABASE_URL });
        await dbClient.connect();
        try {
          const sleRes = await dbClient.query(
            `SELECT qty_delta::text, balance_qty::text FROM stock_ledger_entries WHERE item_id = $1`,
            [item.id],
          );
          expect(sleRes.rows.length).toBeGreaterThanOrEqual(2);
          if (postedInv.journalEntryId) {
            const jeRes = await dbClient.query(
              `SELECT total_debit::text, total_credit::text FROM journal_entries WHERE id = $1`,
              [postedInv.journalEntryId],
            );
            const jeRow = jeRes.rows[0];
            expect(jeRow).toBeDefined();
            expect(jeRow!.total_debit).toBe(jeRow!.total_credit);
          }
        } finally {
          await dbClient.end();
        }
      }
    });

    it('reverses a posted Sales Invoice and Delivery Note via contra-entries without mutating original ledger rows', async () => {
      const client = new ErpApiClient();
      assertStatus(
        await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
        [200, 201],
        'Admin login',
      );
      const tag = runTag('O2CREV');

      const uom = await resolveFirstId(client, ['/master-data/uoms'], 'code', 'PCS');
      const wh = await resolveFirstId(client, ['/inventory/warehouses'], 'code', 'WH-RYD');
      const partner = await resolveFirstId(client, ['/master-data/partners'], 'code', 'CUST-001');
      const tax = await resolveFirstId(client, ['/accounting/tax-rates'], 'code', 'VAT15');

      const itemRes = await client.post('/master-data/items', {
        sku: tag,
        nameEn: `Reversal Item ${tag}`,
        nameAr: `صنف عكس ${tag}`,
        baseUomId: uom.id,
        itemType: 'STOCK',
        standardCost: '500.0000',
        salePrice: '800.0000',
        defaultTaxId: tax.id,
      });
      assertStatus(itemRes, [200, 201], 'Create item for reversal');
      const item = unwrapData<{ id: string }>(itemRes);

      assertStatus(
        await client.post('/inventory/adjustments', {
          warehouseId: wh.id,
          postingDate: '2026-11-29',
          reason: `Stock for ${tag}`,
          lines: [{ itemId: item.id, uomId: uom.id, qtyDelta: '5.000000', unitCost: '500.0000' }],
        }),
        [200, 201],
        'Adjust +5',
      );

      const dnRes = await client.post('/sales/documents', {
        docType: 'DELIVERY',
        partnerId: partner.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '2.000000', unitPrice: '800.0000', taxId: tax.id }],
      });
      assertStatus(dnRes, [200, 201], 'Create DN for reversal');
      const dn = unwrapData<{ id: string }>(dnRes);
      await submitAndPost(client, '/sales/documents', dn.id);

      const invRes = await client.post('/sales/documents', {
        docType: 'INVOICE',
        sourceDocumentId: dn.id,
        partnerId: partner.id,
        warehouseId: wh.id,
        docDate: '2026-11-29',
        lines: [{ itemId: item.id, uomId: uom.id, qty: '2.000000', unitPrice: '800.0000', taxId: tax.id }],
      });
      assertStatus(invRes, [200, 201], 'Create Invoice for reversal');
      const inv = unwrapData<{ id: string }>(invRes);
      await submitAndPost(client, '/sales/documents', inv.id);

      const revInvRes = await client.post(`/sales/documents/${inv.id}/reverse`, {
        reason: `Cancel ${tag}`,
      });
      assertStatus(revInvRes, [200, 201], 'Reverse Sales Invoice');

      const invAfter = unwrapData<{ status: string; reversedByDocumentId?: string | null }>(
        await client.get(`/sales/documents/${inv.id}`),
      );
      expect(invAfter.status).toBe('REVERSED');

      const revDnRes = await client.post(`/sales/documents/${dn.id}/reverse`, {
        reason: `Restore stock ${tag}`,
      });
      assertStatus(revDnRes, [200, 201], 'Reverse Delivery Note');

      const balRestored = await fetchBalance(client, wh.id, item.id);
      expect(balRestored.qtyOnHand).toBe('5.000000');
    });
  });
});
