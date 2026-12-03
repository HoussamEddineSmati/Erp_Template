import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { recentDocumentHref } from '@/lib/dashboard-types';
import {
  buildDocumentPayload,
  findDocType,
  recordLinesToEditable,
  type DocumentFormState,
  type DocumentLineRecord,
} from '@/lib/documents';
import { buildQuery, formatMoneyOrDash, formatQty, isPositiveDecimalString, toDateOnly, todayIso } from '@/lib/format';
import { getDictionary } from '@/lib/i18n';
import { buildAdjustmentPayload, buildTransferPayload } from '@/lib/inventory-forms';
import { buildNavGroups } from '@/lib/nav';
import { buildPrintableInvoice } from '@/lib/print-mapper';
import {
  buildResourcePayload,
  extractItems,
  filterRowsBySearch,
  initialValues,
  validateResourceValues,
  type ResourceField,
} from '@/lib/resource-form';
import { ErrorAlert } from '@/components/erp/Feedback';
import { createEmptyLine, recomputeLine } from '@/components';

describe('lib/format', () => {
  it('builds query strings skipping empty values', () => {
    expect(buildQuery({ a: 1, b: '', c: undefined, d: null, e: 'x y', f: false })).toBe('?a=1&e=x+y&f=false');
    expect(buildQuery({})).toBe('');
  });

  it('formats dates and quantities without float math', () => {
    expect(todayIso(new Date(2026, 0, 5))).toBe('2026-01-05');
    expect(toDateOnly('2026-03-04T10:00:00.000Z')).toBe('2026-03-04');
    expect(toDateOnly(null)).toBe('');
    expect(formatQty('1234.500000')).toBe('1,234.5');
    expect(formatQty('10.000000')).toBe('10');
    expect(formatQty('-0.250000')).toBe('-0.25');
    expect(formatQty(null)).toBe('—');
    expect(formatQty('abc')).toBe('—');
  });

  it('formats money with currency and tolerates missing values', () => {
    expect(formatMoneyOrDash('1234567.8', 'en', 'SAR')).toBe('SAR 1,234,567.8000');
    expect(formatMoneyOrDash('5', 'ar', 'SAR')).toBe('5.0000 SAR');
    expect(formatMoneyOrDash(null, 'en')).toBe('—');
    expect(formatMoneyOrDash('not-a-number', 'en')).toBe('—');
  });

  it('validates positive decimal strings', () => {
    expect(isPositiveDecimalString('1.5')).toBe(true);
    expect(isPositiveDecimalString('0')).toBe(false);
    expect(isPositiveDecimalString('-1')).toBe(false);
    expect(isPositiveDecimalString('x')).toBe(false);
  });
});

describe('lib/resource-form', () => {
  const fields: ResourceField[] = [
    { key: 'code', label: 'Code', type: 'text', required: true },
    { key: 'creditLimit', label: 'Limit', type: 'decimal', defaultValue: '0.0000' },
    { key: 'terms', label: 'Terms', type: 'integer', defaultValue: '30' },
    { key: 'email', label: 'Email', type: 'email', nullable: true },
    { key: 'branchId', label: 'Branch', type: 'select', required: true, createOnly: true },
    { key: 'isActive', label: 'Active', type: 'checkbox', editOnly: true },
  ];
  const messages = { required: 'req', invalidDecimal: 'dec', invalidInteger: 'int' };

  it('extracts arrays from raw or paged results', () => {
    expect(extractItems<number>([1, 2])).toEqual([1, 2]);
    expect(extractItems<number>({ items: [3], total: 1 })).toEqual([3]);
    expect(extractItems<number>(null)).toEqual([]);
  });

  it('validates required, decimal and integer fields per mode', () => {
    const values = initialValues(fields);
    expect(values.creditLimit).toBe('0.0000');
    expect(values.isActive).toBe(false);
    const errors = validateResourceValues(fields, { ...values, creditLimit: '1.2.3', terms: '-4' }, 'create', messages);
    expect(errors.code).toBe('req');
    expect(errors.branchId).toBe('req');
    expect(errors.creditLimit).toBe('dec');
    expect(errors.terms).toBe('int');
    const updateErrors = validateResourceValues(fields, { ...values, code: 'A' }, 'update', messages);
    expect(updateErrors.branchId).toBeUndefined();
  });

  it('builds create/update payloads keeping decimals as strings', () => {
    const base = { code: ' C1 ', creditLimit: '10.50', terms: '45', email: '', branchId: 'b1', isActive: true };
    const created = buildResourcePayload(fields, base, 'create');
    expect(created).toEqual({ code: 'C1', creditLimit: '10.50', terms: 45, branchId: 'b1' });
    const updated = buildResourcePayload(fields, base, 'update');
    expect(updated).toEqual({ code: 'C1', creditLimit: '10.50', terms: 45, email: null, isActive: true });
  });

  it('filters rows by search keys', () => {
    const rows = [{ code: 'AB', nameEn: 'Alpha' }, { code: 'CD', nameEn: 'Beta' }];
    expect(filterRowsBySearch(rows, 'alp', ['code', 'nameEn'])).toEqual([rows[0]]);
    expect(filterRowsBySearch(rows, '', ['code'])).toHaveLength(2);
  });
});

describe('lib/documents', () => {
  const state = (overrides: Partial<DocumentFormState> = {}): DocumentFormState => ({
    partnerId: 'p1',
    warehouseId: '',
    docDate: '2026-02-01',
    dueDate: '',
    currencyCode: 'sar',
    exchangeRate: '',
    notes: '  hello ',
    supplierInvoiceNo: 'SI-1',
    customData: {},
    sourceDocumentId: '',
    lines: [
      {
        ...recomputeLine({
          key: 'l1',
          itemId: 'i1',
          uomId: 'u1',
          description: '',
          qty: '2',
          unitPrice: '10.5000',
          discountAmount: '',
          taxId: 't1',
          taxRatePercent: '15',
        }).line,
      },
      createEmptyLine('l2'),
    ],
    ...overrides,
  });

  it('maps slugs to API doc types', () => {
    expect(findDocType('sales', 'invoices')?.docType).toBe('INVOICE');
    expect(findDocType('sales', 'credit-notes')?.docType).toBe('CREDIT_NOTE');
    expect(findDocType('purchasing', 'bills')?.docType).toBe('BILL');
    expect(findDocType('purchasing', 'nope')).toBeUndefined();
  });

  it('builds a create payload and drops incomplete lines', () => {
    const result = buildDocumentPayload(state(), { domain: 'sales', docType: 'INVOICE', mode: 'create' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload.docType).toBe('INVOICE');
      expect(result.payload.currencyCode).toBe('SAR');
      expect(result.payload.notes).toBe('hello');
      expect(result.payload.warehouseId).toBeNull();
      expect(result.payload).not.toHaveProperty('exchangeRate');
      expect(result.payload).not.toHaveProperty('supplierInvoiceNo');
      expect(result.payload.lines).toEqual([
        { itemId: 'i1', uomId: 'u1', qty: '2', unitPrice: '10.5000', discountAmount: '0.0000', taxId: 't1' },
      ]);
    }
  });

  it('builds update payloads with nullable fields and purchasing extras', () => {
    const result = buildDocumentPayload(state({ notes: '' }), { domain: 'purchasing', mode: 'update' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.payload).not.toHaveProperty('docType');
      expect(result.payload.notes).toBeNull();
      expect(result.payload.supplierInvoiceNo).toBe('SI-1');
    }
  });

  it('rejects missing partner or lines', () => {
    expect(buildDocumentPayload(state({ partnerId: '' }), { domain: 'sales', mode: 'create' })).toEqual({
      ok: false,
      error: 'partnerRequired',
    });
    expect(buildDocumentPayload(state({ lines: [createEmptyLine('x')] }), { domain: 'sales', mode: 'create' })).toEqual({
      ok: false,
      error: 'linesRequired',
    });
  });

  it('maps persisted lines to editable lines with exact decimal totals', () => {
    const record: DocumentLineRecord = {
      id: 'ln1',
      lineNo: 1,
      itemId: 'i1',
      uomId: 'u1',
      description: null,
      qty: '3.000000',
      unitPrice: '0.1000',
      discountAmount: '0.0000',
      taxId: null,
      taxRate: '15.000000',
      taxAmount: '0.0000',
      lineTotal: '0.0000',
    };
    const [line] = recordLinesToEditable([record]);
    expect(line?.lineSubtotal).toBe('0.3000');
    expect(line?.taxAmount).toBe('0.0450');
    expect(line?.lineTotal).toBe('0.3450');
  });
});

describe('lib/inventory-forms', () => {
  const line = { key: 'a', itemId: 'i', qty: '-2.5', unitCost: '' };
  it('builds adjustment payloads', () => {
    const ok = buildAdjustmentPayload({ warehouseId: 'w', postingDate: '2026-01-01', reason: 'count', lines: [line] });
    expect(ok).toEqual({
      ok: true,
      payload: { warehouseId: 'w', postingDate: '2026-01-01', reason: 'count', lines: [{ itemId: 'i', qtyDelta: '-2.5' }] },
    });
    expect(buildAdjustmentPayload({ warehouseId: 'w', postingDate: '2026-01-01', reason: 'x', lines: [line] })).toEqual({
      ok: false,
      error: 'reason',
    });
    expect(
      buildAdjustmentPayload({ warehouseId: 'w', postingDate: '2026-01-01', reason: 'ok', lines: [{ ...line, qty: '0' }] }),
    ).toEqual({ ok: false, error: 'lines' });
  });

  it('builds transfer payloads and rejects identical warehouses', () => {
    expect(
      buildTransferPayload({ fromWarehouseId: 'a', toWarehouseId: 'a', postingDate: '2026-01-01', notes: '', lines: [line] }),
    ).toEqual({ ok: false, error: 'sameWarehouse' });
    const ok = buildTransferPayload({
      fromWarehouseId: 'a',
      toWarehouseId: 'b',
      postingDate: '2026-01-01',
      notes: ' n ',
      lines: [{ ...line, qty: '4' }, { ...line, key: 'b', itemId: '', qty: '' }],
    });
    expect(ok).toEqual({
      ok: true,
      payload: {
        fromWarehouseId: 'a',
        toWarehouseId: 'b',
        postingDate: '2026-01-01',
        notes: 'n',
        lines: [{ itemId: 'i', qty: '4' }],
      },
    });
  });
});

describe('lib/dashboard-types + nav', () => {
  it('resolves recent document hrefs', () => {
    expect(recentDocumentHref('en', { kind: 'SALES', docType: 'INVOICE', id: '1' })).toBe('/en/sales/invoices/1');
    expect(recentDocumentHref('ar', { kind: 'PURCHASE', docType: 'DEBIT_NOTE', id: '2' })).toBe(
      '/ar/purchasing/debit-notes/2',
    );
    expect(recentDocumentHref('en', { kind: 'PAYMENT', docType: 'RECEIPT', id: '3' })).toBe('/en/treasury/payments/3');
    expect(recentDocumentHref('en', { kind: 'SALES', docType: 'UNKNOWN', id: '4' })).toBeNull();
  });

  it('links every feature route (including treasury/accounting/platform) in both locales', () => {
    for (const locale of ['en', 'ar'] as const) {
      const hrefs = buildNavGroups(locale, getDictionary(locale)).flatMap((g) => g.items.map((i) => i.href));
      for (const route of [
        'dashboard',
        'org/companies',
        'org/branches',
        'org/fiscal-years',
        'master-data/partners',
        'master-data/items',
        'master-data/categories',
        'master-data/uoms',
        'master-data/price-lists',
        'inventory/warehouses',
        'inventory/balances',
        'inventory/ledger',
        'inventory/adjustments',
        'sales/quotations',
        'sales/orders',
        'sales/deliveries',
        'sales/invoices',
        'sales/credit-notes',
        'purchasing/orders',
        'purchasing/receipts',
        'purchasing/bills',
        'purchasing/debit-notes',
        'treasury/accounts',
        'treasury/payments',
        'accounting/accounts',
        'accounting/journal-entries',
        'accounting/trial-balance',
        'accounting/general-ledger',
        'platform/users',
        'platform/roles',
        'platform/workflows',
        'platform/audit',
        'platform/custom-fields',
        'platform/sequences',
      ]) {
        expect(hrefs).toContain(`/${locale}/${route}`);
      }
    }
  });
});

describe('lib/print-mapper', () => {
  it('maps a posted invoice to the printable contract', () => {
    const invoice = buildPrintableInvoice({
      doc: {
        id: 'd1',
        docType: 'INVOICE',
        docNumber: 'SINV-RYD-2026-00001',
        status: 'POSTED',
        branchId: 'b',
        partnerId: 'p',
        warehouseId: null,
        sourceDocumentId: null,
        docDate: '2026-02-01',
        dueDate: null,
        currencyCode: 'SAR',
        exchangeRate: '1.000000',
        subtotal: '100.0000',
        discountAmount: '0.0000',
        taxTotal: '15.0000',
        grandTotal: '115.0000',
        paidAmount: '0.0000',
        notes: null,
        customData: {},
        qrPayload: 'QR',
        postedAt: '2026-02-01T08:30:00.000Z',
        createdAt: '2026-02-01T08:00:00.000Z',
        lines: [
          {
            id: 'l1',
            lineNo: 1,
            itemId: 'i1',
            uomId: 'u1',
            description: null,
            qty: '1.000000',
            unitPrice: '100.0000',
            discountAmount: '0.0000',
            taxId: null,
            taxRate: '15.000000',
            taxAmount: '15.0000',
            lineTotal: '115.0000',
          },
        ],
      },
      company: { nameEn: 'Acme', nameAr: 'اكمي', taxNumber: '300000000000003' },
      partner: { nameEn: 'Buyer', nameAr: 'مشتري' },
      items: [{ id: 'i1', sku: 'SKU1', nameEn: 'Widget', nameAr: 'قطعة' }],
      uoms: [{ id: 'u1', code: 'PCS' }],
    });
    expect(invoice.docType).toBe('INVOICE');
    expect(invoice.timestampIso).toBe('2026-02-01T08:30:00.000Z');
    expect(invoice.seller.vatNumber).toBe('300000000000003');
    expect(invoice.qrPayload).toBe('QR');
    expect(invoice.lines[0]).toMatchObject({ sku: 'SKU1', descriptionEn: 'Widget', descriptionAr: 'قطعة', uomCode: 'PCS' });
    expect(invoice.grandTotal).toBe('115.0000');
  });
});

describe('components/Feedback', () => {
  it('renders a localized error alert with retry', () => {
    const html = renderToStaticMarkup(
      createElement(ErrorAlert, { message: 'boom', dict: getDictionary('ar'), onRetry: () => undefined }),
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('boom');
    expect(html).toContain(getDictionary('ar').pages.retry);
  });
});
