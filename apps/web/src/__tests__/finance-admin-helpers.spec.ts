import { describe, expect, it } from 'vitest';
import {
  accountNeedsPartner,
  effectivePaymentCurrency,
  filterDocsByCurrency,
  pruneAllocations,
  startOfDayIso,
  CUSTOM_FIELD_ENTITY_TYPES,
  allocationTotals,
  allocationsOverOpen,
  hasOpenBalance,
  autoAllocate,
  buildJournalPayload,
  buildPaymentPayload,
  buildQueryString,
  checkJournalBalance,
  descendantIdsOf,
  emptyJournalLine,
  emptyPaymentDraft,
  endOfDayIso,
  flattenAccountTree,
  groupPermissionsByModule,
  isMoneyInput,
  outstandingOf,
  paymentActionBody,
  paymentActionPath,
  paymentActionsFor,
  parseOptionList,
  postableAccounts,
  previewSequenceNumber,
  sumMoney,
  toPagedResult,
  validateJournalDraft,
  validatePaymentDraft,
} from '@/features/finance-admin/helpers';
import type {
  JournalLineDraft,
  LedgerAccountNode,
  OpenDocument,
  PlatformPermission,
} from '@/features/finance-admin/types';

function line(key: string, accountId: string, debit: string, credit: string): JournalLineDraft {
  return { key, accountId, partnerId: '', description: '', debit, credit };
}

function node(id: string, code: string, isGroup: boolean, children: LedgerAccountNode[] = []): LedgerAccountNode {
  return {
    id,
    code,
    nameEn: code,
    nameAr: code,
    accountType: 'ASSET',
    subType: null,
    parentId: null,
    isGroup,
    requiresPartner: false,
    normalBalance: 'DEBIT',
    currencyCode: null,
    isActive: true,
    children,
  };
}

describe('finance-admin helpers: query + list shaping', () => {
  it('builds query strings skipping blank values', () => {
    expect(buildQueryString({ a: 'x', b: '', c: undefined, d: false, e: 0 })).toBe('?a=x&d=false&e=0');
    expect(buildQueryString({ a: '  ' })).toBe('');
  });

  it('normalizes arrays and paged envelopes', () => {
    expect(toPagedResult([1, 2, 3]).total).toBe(3);
    const paged = toPagedResult<number>({ items: [1], total: 9, page: 2, pageSize: 1 });
    expect(paged).toEqual({ items: [1], total: 9, page: 2, pageSize: 1 });
    expect(toPagedResult(null).items).toEqual([]);
  });
});

describe('finance-admin helpers: exact decimal money', () => {
  it('sums without binary float drift', () => {
    expect(sumMoney(['0.1', '0.2'])).toBe('0.3000');
    expect(sumMoney(['', 'abc', '10.5000'])).toBe('10.5000');
  });

  it('validates money input to at most 4 decimals', () => {
    expect(isMoneyInput('12.3456')).toBe(true);
    expect(isMoneyInput('12.34567')).toBe(false);
    expect(isMoneyInput('-1')).toBe(false);
    expect(isMoneyInput('1e5')).toBe(false);
  });

  it('computes outstanding and never goes negative', () => {
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '40.2500' })).toBe('59.7500');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '100.0000' })).toBe('0.0000');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '120.0000' })).toBe('0.0000');
  });

  it('subtracts creditedAmount from the open balance (missing = 0)', () => {
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '30.0000', creditedAmount: '20.1000' })).toBe('49.9000');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '30.0000', creditedAmount: '0.0000' })).toBe('70.0000');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '30.0000' })).toBe('70.0000');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '30.0000', creditedAmount: null })).toBe('70.0000');
    expect(outstandingOf({ grandTotal: '0.3000', paidAmount: '0.1000', creditedAmount: '0.2000' })).toBe('0.0000');
    expect(outstandingOf({ grandTotal: '100.0000', paidAmount: '60.0000', creditedAmount: '50.0000' })).toBe('0.0000');
  });

  it('treats fully credited documents as closed and caps allocations at the open balance', () => {
    const credited = { id: 'c', grandTotal: '100.0000', paidAmount: '0.0000', creditedAmount: '100.0000' };
    const partial = { id: 'p', grandTotal: '100.0000', paidAmount: '10.0000', creditedAmount: '40.0000' };
    expect(hasOpenBalance(credited)).toBe(false);
    expect(hasOpenBalance(partial)).toBe(true);
    expect(allocationsOverOpen({ c: '1', p: '50.0000' }, [credited, partial])).toEqual(['c']);
    expect(allocationsOverOpen({ p: '50.0001' }, [partial])).toEqual(['p']);
    expect(allocationsOverOpen({ p: '50' }, [partial])).toEqual([]);
  });
});

describe('finance-admin helpers: journal balance', () => {
  it('detects 0.1 + 0.2 = 0.3 as balanced (decimal, not float)', () => {
    const result = checkJournalBalance([
      line('a', 'x', '0.1', ''),
      line('b', 'y', '0.2', ''),
      line('c', 'z', '', '0.3'),
    ]);
    expect(result.totalDebit).toBe('0.3000');
    expect(result.isBalanced).toBe(true);
    expect(result.difference).toBe('0.0000');
  });

  it('flags unbalanced, invalid and empty drafts', () => {
    expect(checkJournalBalance([line('a', 'x', '10', ''), line('b', 'y', '', '9.9999')]).isBalanced).toBe(false);
    expect(checkJournalBalance([line('a', 'x', 'abc', ''), line('b', 'y', '', '1')]).hasInvalid).toBe(true);
    expect(checkJournalBalance([emptyJournalLine('a'), emptyJournalLine('b')]).isBalanced).toBe(false);
  });

  it('reports every validation issue for a bad draft', () => {
    const issues = validateJournalDraft('', [line('a', '', '5', '5')]);
    expect(issues).toEqual(
      expect.arrayContaining(['DATE_REQUIRED', 'MIN_TWO_LINES', 'ACCOUNT_REQUIRED', 'LINE_BOTH_SIDES', 'UNBALANCED']),
    );
  });

  it('accepts a balanced two-line draft and builds a clean payload', () => {
    const lines = [line('a', 'acc-1', '100', ''), line('b', 'acc-2', '', '100.0000')];
    expect(validateJournalDraft('2026-01-31', lines)).toEqual([]);
    const payload = buildJournalPayload('2026-01-31', '  rent ', lines, 'SAR');
    expect(payload.memo).toBe('rent');
    expect(payload.lines[0]).toMatchObject({ accountId: 'acc-1', debit: '100.0000', credit: '0.0000' });
    expect(payload.lines[1]).toMatchObject({ debit: '0.0000', credit: '100.0000' });
  });
});

describe('finance-admin helpers: chart of accounts tree', () => {
  const tree = [
    node('1', '1000', true, [node('2', '1100', true, [node('3', '1110', false)]), node('4', '1200', false)]),
    node('5', '2000', false),
  ];

  it('flattens with depth and finds descendants', () => {
    const rows = flattenAccountTree(tree);
    expect(rows.map((r) => `${r.account.code}:${r.depth}`)).toEqual([
      '1000:0',
      '1100:1',
      '1110:2',
      '1200:1',
      '2000:0',
    ]);
    expect([...descendantIdsOf(rows, '1')].sort()).toEqual(['2', '3', '4']);
    expect([...descendantIdsOf(rows, '2')]).toEqual(['3']);
    expect(descendantIdsOf(rows, 'missing').size).toBe(0);
  });

  it('only offers active leaf accounts for posting', () => {
    const rows = flattenAccountTree(tree);
    expect(postableAccounts(rows).map((r) => r.account.code)).toEqual(['1110', '1200', '2000']);
  });
});

describe('finance-admin helpers: payments', () => {
  const docs: OpenDocument[] = [
    { id: 'd1', docNumber: 'INV-1', docType: 'INVOICE', status: 'POSTED', grandTotal: '100.0000', paidAmount: '30.0000' },
    { id: 'd2', docNumber: 'INV-2', docType: 'INVOICE', status: 'POSTED', grandTotal: '50.0000', paidAmount: '0.0000' },
    { id: 'd3', docNumber: 'INV-3', docType: 'INVOICE', status: 'POSTED', grandTotal: '10.0000', paidAmount: '10.0000' },
  ];

  it('auto-allocates against the credited-adjusted open balance', () => {
    const withCredit: OpenDocument[] = [
      { id: 'a', docNumber: 'A', docType: 'INVOICE', status: 'POSTED', grandTotal: '100.0000', paidAmount: '0.0000', creditedAmount: '100.0000' },
      { id: 'b', docNumber: 'B', docType: 'INVOICE', status: 'POSTED', grandTotal: '100.0000', paidAmount: '10.0000', creditedAmount: '40.0000' },
    ];
    expect(autoAllocate('500', withCredit)).toEqual({ b: '50.0000' });
  });

  it('auto-allocates greedily and exactly', () => {
    expect(autoAllocate('100.0000', docs)).toEqual({ d1: '70.0000', d2: '30.0000' });
    expect(autoAllocate('500', docs)).toEqual({ d1: '70.0000', d2: '50.0000' });
    expect(autoAllocate('', docs)).toEqual({});
  });

  it('computes allocation totals and detects over-allocation', () => {
    const ok = allocationTotals('100', [{ allocatedAmount: '60.5' }, { allocatedAmount: '39.5' }]);
    expect(ok).toEqual({ allocated: '100.0000', unallocated: '0.0000', exceeds: false });
    expect(allocationTotals('100', [{ allocatedAmount: '100.0001' }]).exceeds).toBe(true);
  });

  it('sends the account currency when the draft currency is blank', () => {
    const base = { ...emptyPaymentDraft('2026-02-01'), partnerId: 'p1', bankCashAccountId: 'b1', amount: '10' };
    expect(buildPaymentPayload({ ...base, accountCurrencyCode: 'usd' }, 'create').currencyCode).toBe('USD');
    expect(buildPaymentPayload({ ...base, currencyCode: 'eur', accountCurrencyCode: 'USD' }, 'create').currencyCode).toBe('EUR');
    expect(buildPaymentPayload(base, 'create').currencyCode).toBeUndefined();
  });

  it('validates drafts and builds create/update payloads', () => {
    const draft = {
      ...emptyPaymentDraft('2026-02-01'),
      partnerId: 'p1',
      bankCashAccountId: 'b1',
      amount: '100',
      allocations: { d1: '70', d2: '' },
    };
    expect(validatePaymentDraft(draft)).toEqual([]);
    const create = buildPaymentPayload(draft, 'create');
    expect(create).toMatchObject({ paymentType: 'RECEIPT', amount: '100.0000' });
    expect(create.allocations).toEqual([{ targetType: 'SALES_INVOICE', targetId: 'd1', allocatedAmount: '70.0000' }]);
    const update = buildPaymentPayload({ ...draft, paymentType: 'PAYMENT', memo: '' }, 'update');
    expect(update).not.toHaveProperty('paymentType');
    expect(update.memo).toBeNull();
    expect(update.allocations[0]?.targetType).toBe('SUPPLIER_BILL');

    expect(validatePaymentDraft({ ...draft, partnerId: '', amount: '0' })).toEqual(
      expect.arrayContaining(['PARTNER_REQUIRED', 'AMOUNT_INVALID']),
    );
    expect(validatePaymentDraft({ ...draft, allocations: { d1: '100.0001' } })).toContain('ALLOCATION_EXCEEDS');
    expect(validatePaymentDraft({ ...draft, allocations: { d1: 'x' } })).toContain('ALLOCATION_INVALID');
  });

  it('derives workflow actions from status', () => {
    expect(paymentActionsFor('DRAFT')).toEqual(['SUBMIT']);
    expect(paymentActionsFor('PENDING_APPROVAL')).toEqual(['APPROVE', 'REJECT']);
    expect(paymentActionsFor('APPROVED')).toEqual(['POST']);
    expect(paymentActionsFor('POSTED')).toEqual(['REVERSE']);
    expect(paymentActionsFor('REVERSED')).toEqual([]);
    expect(paymentActionsFor(undefined)).toEqual([]);
    expect(paymentActionPath('abc', 'APPROVE')).toBe('/treasury/payments/abc/approve');
  });

  it('builds workflow action bodies (comment optional client-side)', () => {
    expect(paymentActionBody('APPROVE', ' ok ')).toEqual({ comment: 'ok' });
    expect(paymentActionBody('REVERSE', 'dup')).toEqual({ reason: 'dup' });
    expect(paymentActionBody('POST', 'x')).toBeUndefined();
  });
});

describe('finance-admin helpers: platform', () => {
  it('groups permissions by module', () => {
    const mk = (code: string, module: string): PlatformPermission => ({
      id: code,
      code,
      module,
      resource: 'r',
      action: 'a',
      descriptionEn: '',
      descriptionAr: '',
    });
    const groups = groupPermissionsByModule([mk('b:x:1', 'b'), mk('a:x:2', 'a'), mk('a:x:1', 'a')]);
    expect(groups.map((g) => g.module)).toEqual(['a', 'b']);
    expect(groups[0]?.items.map((p) => p.code)).toEqual(['a:x:1', 'a:x:2']);
  });

  it('parses select options and previews sequences', () => {
    expect(parseOptionList('a, b\nb ,, c')).toEqual(['a', 'b', 'c']);
    expect(previewSequenceNumber('SINV', 'RYD', 2026, 7, 5)).toBe('SINV-RYD-2026-00007');
  });

  it('converts date filters to local-day bounds', () => {
    expect(startOfDayIso('2026-03-01')).toBe(new Date(2026, 2, 1, 0, 0, 0, 0).toISOString());
    expect(endOfDayIso('2026-03-01')).toBe(new Date(2026, 2, 1, 23, 59, 59, 999).toISOString());
    expect(endOfDayIso('2026-02-30')).toBe('2026-02-30');
    expect(endOfDayIso('')).toBe('');
  });

  it('uses exact lowercase custom-field entity types', () => {
    expect(CUSTOM_FIELD_ENTITY_TYPES.map((e) => e.value)).toEqual([
      'sales_document',
      'purchase_document',
      'partner',
      'item',
      'payment_entry',
      'journal_entry',
      'job_order',
    ]);
  });

  it('filters open documents by effective payment currency and prunes allocations', () => {
    expect(effectivePaymentCurrency('usd', 'SAR')).toBe('USD');
    expect(effectivePaymentCurrency('', 'sar')).toBe('SAR');
    expect(effectivePaymentCurrency('', undefined)).toBe('');
    const docs = [
      { id: 'a', currencyCode: 'SAR' },
      { id: 'b', currencyCode: 'USD' },
    ];
    expect(filterDocsByCurrency(docs, 'SAR').map((d) => d.id)).toEqual(['a']);
    expect(filterDocsByCurrency(docs, '').length).toBe(2);
    const mixed = [...docs, { id: 'c', currencyCode: null }, { id: 'd' }];
    expect(filterDocsByCurrency(mixed, 'SAR').map((d) => d.id)).toEqual(['a']);
    expect(pruneAllocations({ a: '5.0000', b: '6.0000' }, new Set(['a']))).toEqual({ a: '5.0000' });
  });

  it('requires a partner on control-account journal lines and sends base currency', () => {
    const accounts = [
      { id: 'ar', requiresPartner: false, subType: 'RECEIVABLE' },
      { id: 'cash', requiresPartner: false, subType: null },
      { id: 'cp', requiresPartner: true, subType: null },
    ];
    expect(accountNeedsPartner(accounts[0])).toBe(true);
    expect(accountNeedsPartner(accounts[1])).toBe(false);
    const mk = (key: string, accountId: string, partnerId: string, debit: string, credit: string) => ({
      key,
      accountId,
      partnerId,
      description: '',
      debit,
      credit,
    });
    const bad = [mk('1', 'ar', '', '10', ''), mk('2', 'cash', '', '', '10')];
    expect(validateJournalDraft('2026-01-01', bad, accounts)).toContain('PARTNER_REQUIRED');
    const good = [mk('1', 'cp', 'p-1', '10', ''), mk('2', 'cash', '', '', '10')];
    expect(validateJournalDraft('2026-01-01', good, accounts)).toEqual([]);
    const payload = buildJournalPayload('2026-01-01', '', good, 'USD');
    expect(payload.lines[0]).toMatchObject({ partnerId: 'p-1', currencyCode: 'USD', exchangeRate: '1.000000' });
    expect(payload.lines[1]?.partnerId).toBeUndefined();
  });
});
