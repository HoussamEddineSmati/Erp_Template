import { describe, expect, it } from 'vitest';
import { buildLoginHref, sanitizeNextPath } from '@/lib/auth-redirect';
import {
  buildDocumentPayload,
  canPrintDocuments,
  findDocType,
  isPrintableStatus,
  PURCHASING_DOC_TYPES,
  SALES_DOC_TYPES,
  isEligibleSourceDocument,
  type DocumentFormState,
} from '@/lib/documents';
import { buildAdjustmentPayload, buildTransferPayload } from '@/lib/inventory-forms';
import { MONEY_PATTERN, validateResourceValues, type ResourceField } from '@/lib/resource-form';

describe('sanitizeNextPath', () => {
  it('accepts same-locale app paths (with query)', () => {
    expect(sanitizeNextPath('/en/sales/invoices?page=2', 'en')).toBe('/en/sales/invoices?page=2');
    expect(sanitizeNextPath('/ar/dashboard', 'ar')).toBe('/ar/dashboard');
  });

  it('rejects absolute, protocol-relative and foreign-locale targets', () => {
    const bad: Array<string | null | undefined> = [
      'https://evil.example/en/x',
      '//evil.example/en/',
      '/\\evil.example',
      '/ar/dashboard',
      'en/dashboard',
      '/en/\nfoo',
      '/en/login',
      '/en/login?next=/en/x',
      '/en/\\evil.example',
      '',
      null,
      undefined,
    ];
    for (const value of bad) {
      expect(sanitizeNextPath(value, 'en')).toBeNull();
    }
  });

  it('builds a login href that remembers the current path', () => {
    expect(buildLoginHref('en', '/en/sales/orders')).toBe('/en/login?next=%2Fen%2Fsales%2Forders');
    expect(buildLoginHref('en', '/en/login')).toBe('/en/login');
    expect(buildLoginHref('en', 'https://x.test')).toBe('/en/login');
  });
});

describe('money validation (non-negative, 4dp)', () => {
  const moneyField: ResourceField = { key: 'creditLimit', label: 'Limit', type: 'decimal', money: true };
  const rateField: ResourceField = { key: 'rate', label: 'Rate', type: 'decimal' };
  const messages = { required: 'r', invalidDecimal: 'bad', invalidInteger: 'int' };

  it('exports a 4dp non-negative pattern', () => {
    expect(MONEY_PATTERN.test('10.2500')).toBe(true);
    expect(MONEY_PATTERN.test('10.25001')).toBe(false);
    expect(MONEY_PATTERN.test('-1')).toBe(false);
  });

  it('rejects negatives and 5+ decimals for money fields only', () => {
    const run = (field: ResourceField, value: string) =>
      validateResourceValues([field], { [field.key]: value }, 'create', messages);
    expect(run(moneyField, '-5')).toEqual({ creditLimit: 'bad' });
    expect(run(moneyField, '1.23456')).toEqual({ creditLimit: 'bad' });
    expect(run(moneyField, '1.2345')).toEqual({});
    expect(run(rateField, '1.234567')).toEqual({});
    expect(run(rateField, '-1.5')).toEqual({});
  });
});

describe('inventory forms reject partially filled lines', () => {
  const ok = { key: 'a', itemId: 'i', qty: '2', unitCost: '' };
  const blank = { key: 'b', itemId: '', qty: '', unitCost: '' };

  it('adjustment: ignores untouched rows but errors on partial ones', () => {
    const base = { warehouseId: 'w', postingDate: '2026-01-01', reason: 'count' };
    expect(buildAdjustmentPayload({ ...base, lines: [ok, blank] }).ok).toBe(true);
    expect(buildAdjustmentPayload({ ...base, lines: [ok, { ...blank, qty: '3' }] })).toEqual({
      ok: false,
      error: 'lines',
    });
    expect(buildAdjustmentPayload({ ...base, lines: [ok, { ...blank, itemId: 'x' }] })).toEqual({
      ok: false,
      error: 'lines',
    });
    expect(buildAdjustmentPayload({ ...base, lines: [{ ...ok, unitCost: '-1' }] })).toEqual({
      ok: false,
      error: 'lines',
    });
  });

  it('transfer: partial or non-positive rows error instead of being dropped', () => {
    const base = { fromWarehouseId: 'a', toWarehouseId: 'b', postingDate: '2026-01-01', notes: '' };
    expect(buildTransferPayload({ ...base, lines: [ok, blank] }).ok).toBe(true);
    expect(buildTransferPayload({ ...base, lines: [ok, { ...ok, key: 'c', qty: '' }] })).toEqual({
      ok: false,
      error: 'lines',
    });
    expect(buildTransferPayload({ ...base, lines: [ok, { ...ok, key: 'c', qty: '-1' }] })).toEqual({
      ok: false,
      error: 'lines',
    });
  });
});

describe('document source lineage and permissions', () => {
  const line = {
    key: 'l',
    itemId: 'i',
    uomId: 'u',
    description: '',
    qty: '1',
    unitPrice: '5',
    discountAmount: '',
    taxId: null,
    taxRatePercent: '0',
  } as unknown as DocumentFormState['lines'][number];
  const state: DocumentFormState = {
    partnerId: 'p',
    warehouseId: '',
    docDate: '2026-01-01',
    dueDate: '',
    currencyCode: '',
    exchangeRate: '',
    notes: '',
    supplierInvoiceNo: '',
    customData: {},
    sourceDocumentId: '',
    lines: [line],
  };

  it('sends sourceDocumentId and requires it for credit notes', () => {
    expect(findDocType('sales', 'credit-notes')?.sourceRequired).toBe(true);
    expect(
      buildDocumentPayload(state, { domain: 'sales', docType: 'CREDIT_NOTE', mode: 'create', sourceRequired: true }),
    ).toEqual({ ok: false, error: 'sourceRequired' });
    const res = buildDocumentPayload(
      { ...state, sourceDocumentId: 'inv-1' },
      { domain: 'sales', docType: 'CREDIT_NOTE', mode: 'create', sourceRequired: true },
    );
    expect(res.ok && res.payload.sourceDocumentId).toBe('inv-1');
  });

  it('filters eligible sources like the API', () => {
    const credit = findDocType('sales', 'credit-notes')!;
    const invoice = findDocType('sales', 'invoices')!;
    const posted = { docType: 'INVOICE', status: 'POSTED', partnerId: 'p' };
    expect(isEligibleSourceDocument(credit, posted, 'p')).toBe(true);
    expect(isEligibleSourceDocument(credit, { ...posted, status: 'DRAFT' }, 'p')).toBe(false);
    expect(isEligibleSourceDocument(credit, posted, 'other')).toBe(false);
    expect(isEligibleSourceDocument(credit, { ...posted, docType: 'ORDER' }, 'p')).toBe(false);
    expect(isEligibleSourceDocument(invoice, { ...posted, docType: 'DELIVERY', status: 'APPROVED' }, 'p')).toBe(false);
    expect(isEligibleSourceDocument(invoice, { ...posted, docType: 'ORDER', status: 'APPROVED' }, 'p')).toBe(true);
    expect(isEligibleSourceDocument(invoice, { ...posted, docType: 'ORDER', status: 'REVERSED' }, 'p')).toBe(false);
  });

  it('maps every doc type to workflow permission codes', () => {
    expect(findDocType('sales', 'invoices')?.permissions.post).toBe('sales:invoice:post');
    expect(findDocType('purchasing', 'bills')?.permissions.reverse).toBe('purchasing:bill:reverse');
    expect(findDocType('purchasing', 'orders')?.permissions.approve).toBe('purchasing:order:approve');
    expect(findDocType('sales', 'deliveries')?.permissions.create).toBe('sales:delivery:post');
  });
});

describe('document permission map and print rule', () => {
  it('uses sales:invoice:update for invoice / credit note PATCH', () => {
    expect(findDocType('sales', 'invoices')?.permissions.update).toBe('sales:invoice:update');
    expect(findDocType('sales', 'credit-notes')?.permissions.update).toBe('sales:invoice:update');
    expect(findDocType('sales', 'invoices')?.permissions.create).toBe('sales:invoice:create');
  });

  it('defines an update permission for every doc type', () => {
    for (const cfg of [...SALES_DOC_TYPES, ...PURCHASING_DOC_TYPES]) {
      expect(cfg.permissions.update).toMatch(/^(sales|purchasing):/);
    }
    expect(findDocType('purchasing', 'bills')?.permissions.update).toBe('purchasing:bill:create');
  });

  it('prints only POSTED documents', () => {
    expect(isPrintableStatus('POSTED')).toBe(true);
    for (const status of ['DRAFT', 'APPROVED', 'REVERSED', null, undefined]) {
      expect(isPrintableStatus(status)).toBe(false);
    }
  });

  it('accepts either print permission', () => {
    expect(canPrintDocuments((c) => c === 'sales:invoice:print')).toBe(true);
    expect(canPrintDocuments((c) => c === 'printing:document:render')).toBe(true);
    expect(canPrintDocuments(() => false)).toBe(false);
  });
});
