import {
  assertBalanced,
  compareDecimal,
  roundMoney,
  subMoney,
  toDecimal,
} from '@erp/shared/money';
import { canTransition, type DocumentAction } from '@erp/shared/document-lifecycle';
import type {
  FlatAccountRow,
  LedgerAccount,
  JournalLineDraft,
  LedgerAccountNode,
  OpenDocument,
  PagedResult,
  PaymentAllocation,
  PaymentEntry,
  PaymentMethod,
  PaymentStatus,
  PaymentTargetType,
  PaymentType,
  PlatformPermission,
} from './types';

export type QueryValue = string | number | boolean | null | undefined;

export function buildQueryString(params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) {
      continue;
    }
    const text = String(value).trim();
    if (text.length === 0) {
      continue;
    }
    search.set(key, text);
  }
  const out = search.toString();
  return out.length > 0 ? `?${out}` : '';
}

export function withQuery(path: string, params: Record<string, QueryValue>): string {
  return `${path}${buildQueryString(params)}`;
}

/** Accepts either a bare array or the `{ items, total, page, pageSize }` envelope. */
export function toPagedResult<T>(payload: unknown, fallbackPageSize = 25): PagedResult<T> {
  if (Array.isArray(payload)) {
    return { items: payload as T[], total: payload.length, page: 1, pageSize: payload.length };
  }
  if (payload !== null && typeof payload === 'object' && 'items' in payload) {
    const p = payload as Partial<PagedResult<T>>;
    const items = Array.isArray(p.items) ? p.items : [];
    return {
      items,
      total: typeof p.total === 'number' ? p.total : items.length,
      page: typeof p.page === 'number' ? p.page : 1,
      pageSize: typeof p.pageSize === 'number' ? p.pageSize : fallbackPageSize,
    };
  }
  return { items: [], total: 0, page: 1, pageSize: fallbackPageSize };
}

export function toArray<T>(payload: unknown): T[] {
  return toPagedResult<T>(payload).items;
}

export function errorMessageOf(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim().length > 0) {
    return err;
  }
  return fallback;
}

/* ------------------------------ Money helpers ------------------------------ */

const MONEY_INPUT_REGEX = /^\d+(\.\d{1,4})?$/;
const RATE_INPUT_REGEX = /^\d+(\.\d{1,6})?$/;

export function isMoneyInput(value: string): boolean {
  return MONEY_INPUT_REGEX.test(value.trim());
}

export function isRateInput(value: string): boolean {
  return RATE_INPUT_REGEX.test(value.trim()) && toDecimal(value.trim()).gt(0);
}

export function isPositiveMoney(value: string): boolean {
  return isMoneyInput(value) && toDecimal(value.trim()).gt(0);
}

/** Exact decimal sum of money strings. Invalid or blank entries are ignored. */
export function sumMoney(values: ReadonlyArray<string>): string {
  let total = toDecimal('0');
  for (const raw of values) {
    const v = raw.trim();
    if (v.length === 0 || !isMoneyInput(v)) {
      continue;
    }
    total = total.plus(toDecimal(v));
  }
  return roundMoney(total);
}

/* ------------------------------- Journal lines ------------------------------ */

export interface JournalBalanceView {
  totalDebit: string;
  totalCredit: string;
  difference: string;
  isBalanced: boolean;
  hasInvalid: boolean;
}

function lineAmount(raw: string): string | null {
  const v = raw.trim();
  if (v.length === 0) {
    return '0';
  }
  return isMoneyInput(v) ? v : null;
}

/** Balance check using exact decimals (@erp/shared/money assertBalanced). */
export function checkJournalBalance(lines: ReadonlyArray<JournalLineDraft>): JournalBalanceView {
  let hasInvalid = false;
  const normalized: Array<{ baseDebit: string; baseCredit: string }> = [];
  for (const line of lines) {
    const d = lineAmount(line.debit);
    const c = lineAmount(line.credit);
    if (d === null || c === null) {
      hasInvalid = true;
      normalized.push({ baseDebit: '0', baseCredit: '0' });
      continue;
    }
    normalized.push({ baseDebit: d, baseCredit: c });
  }
  const result = assertBalanced(normalized);
  const hasPositive = normalized.some(
    (l) => toDecimal(l.baseDebit).gt(0) || toDecimal(l.baseCredit).gt(0),
  );
  return {
    totalDebit: result.totalDebit,
    totalCredit: result.totalCredit,
    difference: result.difference,
    isBalanced: result.isBalanced && !hasInvalid && hasPositive,
    hasInvalid,
  };
}

export type JournalDraftIssue =
  | 'DATE_REQUIRED'
  | 'MIN_TWO_LINES'
  | 'ACCOUNT_REQUIRED'
  | 'PARTNER_REQUIRED'
  | 'LINE_AMOUNT_INVALID'
  | 'LINE_BOTH_SIDES'
  | 'LINE_NO_AMOUNT'
  | 'UNBALANCED';

export type PartnerRuleAccount = Pick<LedgerAccount, 'id' | 'requiresPartner' | 'subType'>;

/** Mirrors the posting engine: requiresPartner or RECEIVABLE/PAYABLE sub-type needs a partner. */
export function accountNeedsPartner(
  account: Pick<LedgerAccount, 'requiresPartner' | 'subType'> | undefined,
): boolean {
  return !!account && (account.requiresPartner || account.subType === 'RECEIVABLE' || account.subType === 'PAYABLE');
}

export function validateJournalDraft(
  postingDate: string,
  lines: ReadonlyArray<JournalLineDraft>,
  accounts: ReadonlyArray<PartnerRuleAccount> = [],
): JournalDraftIssue[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const issues = new Set<JournalDraftIssue>();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(postingDate.trim())) {
    issues.add('DATE_REQUIRED');
  }
  if (lines.length < 2) {
    issues.add('MIN_TWO_LINES');
  }
  for (const line of lines) {
    if (line.accountId.trim().length === 0) {
      issues.add('ACCOUNT_REQUIRED');
    } else if (accountNeedsPartner(byId.get(line.accountId)) && line.partnerId.trim().length === 0) {
      issues.add('PARTNER_REQUIRED');
    }
    const d = lineAmount(line.debit);
    const c = lineAmount(line.credit);
    if (d === null || c === null) {
      issues.add('LINE_AMOUNT_INVALID');
      continue;
    }
    const dPos = toDecimal(d).gt(0);
    const cPos = toDecimal(c).gt(0);
    if (dPos && cPos) {
      issues.add('LINE_BOTH_SIDES');
    } else if (!dPos && !cPos) {
      issues.add('LINE_NO_AMOUNT');
    }
  }
  if (!checkJournalBalance(lines).isBalanced) {
    issues.add('UNBALANCED');
  }
  return [...issues];
}

export function buildJournalPayload(
  postingDate: string,
  memo: string,
  lines: ReadonlyArray<JournalLineDraft>,
  baseCurrency: string,
) {
  return {
    postingDate: postingDate.trim(),
    memo: memo.trim().length > 0 ? memo.trim() : undefined,
    lines: lines.map((line) => {
      const d = lineAmount(line.debit) ?? '0';
      const c = lineAmount(line.credit) ?? '0';
      return {
        accountId: line.accountId,
        partnerId: line.partnerId.trim().length > 0 ? line.partnerId : undefined,
        description: line.description.trim().length > 0 ? line.description.trim() : undefined,
        currencyCode: baseCurrency,
        exchangeRate: '1.000000',
        debit: roundMoney(d),
        credit: roundMoney(c),
      };
    }),
  };
}

export function emptyJournalLine(key: string): JournalLineDraft {
  return { key, accountId: '', partnerId: '', description: '', debit: '', credit: '' };
}

/* -------------------------------- Accounts --------------------------------- */

export function flattenAccountTree(
  nodes: ReadonlyArray<LedgerAccountNode>,
  depth = 0,
): FlatAccountRow[] {
  const rows: FlatAccountRow[] = [];
  for (const node of nodes) {
    const { children, ...account } = node;
    rows.push({ account, depth, hasChildren: children.length > 0 });
    if (children.length > 0) {
      rows.push(...flattenAccountTree(children, depth + 1));
    }
  }
  return rows;
}

/** Group accounts cannot receive postings; inactive ones are hidden from pickers. */
export function postableAccounts(rows: ReadonlyArray<FlatAccountRow>): FlatAccountRow[] {
  return rows.filter((r) => !r.account.isGroup && r.account.isActive);
}


/** Ids of every account below `id` in a depth-ordered flattened tree (used to prevent parent cycles). */
export function descendantIdsOf(rows: ReadonlyArray<FlatAccountRow>, id: string): Set<string> {
  const result = new Set<string>();
  const start = rows.findIndex((r) => r.account.id === id);
  if (start === -1) {
    return result;
  }
  const baseDepth = rows[start]?.depth ?? 0;
  for (let i = start + 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.depth <= baseDepth) {
      break;
    }
    result.add(row.account.id);
  }
  return result;
}

export function filterAccountRows(
  rows: ReadonlyArray<FlatAccountRow>,
  needle: string,
): FlatAccountRow[] {
  const q = needle.trim().toLowerCase();
  if (q === '') {
    return [...rows];
  }
  return rows.filter(
    (r) =>
      r.account.code.toLowerCase().includes(q) ||
      r.account.nameEn.toLowerCase().includes(q) ||
      r.account.nameAr.includes(needle.trim()),
  );
}

/* -------------------------------- Payments --------------------------------- */

export function targetTypeForPayment(paymentType: PaymentType): PaymentTargetType {
  return paymentType === 'RECEIPT' ? 'SALES_INVOICE' : 'SUPPLIER_BILL';
}

export function openDocumentsPath(paymentType: PaymentType): { path: string; docType: string } {
  return paymentType === 'RECEIPT'
    ? { path: '/sales/documents', docType: 'INVOICE' }
    : { path: '/purchasing/documents', docType: 'BILL' };
}

/** Open balance = grandTotal - paidAmount - creditedAmount (missing/blank creditedAmount = 0), floored at 0. */
export function outstandingOf(
  doc: Pick<OpenDocument, 'grandTotal' | 'paidAmount'> & { creditedAmount?: string | null },
): string {
  const credited = doc.creditedAmount && doc.creditedAmount.trim() !== '' ? doc.creditedAmount : '0';
  const rem = subMoney(subMoney(doc.grandTotal, doc.paidAmount), credited);
  return compareDecimal(rem, '0') > 0 ? rem : roundMoney('0');
}

/** True when the document still has a positive open balance (eligible for allocation). */
export function hasOpenBalance(
  doc: Pick<OpenDocument, 'grandTotal' | 'paidAmount'> & { creditedAmount?: string | null },
): boolean {
  return compareDecimal(outstandingOf(doc), '0') > 0;
}

/** Ids of documents whose allocated amount exceeds the document open balance (exact decimals). */
export function allocationsOverOpen(
  allocations: Readonly<Record<string, string>>,
  docs: ReadonlyArray<Parameters<typeof outstandingOf>[0] & { id: string }>,
): string[] {
  const out: string[] = [];
  for (const doc of docs) {
    const raw = (allocations[doc.id] ?? '').trim();
    if (raw === '' || !isMoneyInput(raw)) {
      continue;
    }
    if (compareDecimal(raw, outstandingOf(doc)) > 0) {
      out.push(doc.id);
    }
  }
  return out;
}

export interface AllocationTotals {
  allocated: string;
  unallocated: string;
  exceeds: boolean;
}

export function allocationTotals(
  amount: string,
  allocations: ReadonlyArray<Pick<PaymentAllocation, 'allocatedAmount'>>,
): AllocationTotals {
  const allocated = sumMoney(allocations.map((a) => a.allocatedAmount));
  const base = isMoneyInput(amount) ? amount.trim() : '0';
  return {
    allocated,
    unallocated: subMoney(base, allocated),
    exceeds: compareDecimal(allocated, base) > 0,
  };
}

/** Greedy allocation of `amount` across open documents in the given order (exact decimals). */
export function autoAllocate(
  amount: string,
  docs: ReadonlyArray<OpenDocument>,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isPositiveMoney(amount)) {
    return result;
  }
  let remaining = toDecimal(amount.trim());
  for (const doc of docs) {
    if (!remaining.gt(0)) {
      break;
    }
    const due = toDecimal(outstandingOf(doc));
    if (!due.gt(0)) {
      continue;
    }
    const take = due.lt(remaining) ? due : remaining;
    result[doc.id] = roundMoney(take);
    remaining = remaining.minus(take);
  }
  return result;
}

export function paymentActionsFor(status: PaymentStatus | undefined): DocumentAction[] {
  if (!status) {
    return [];
  }
  const out: DocumentAction[] = [];
  if (canTransition(status, 'PENDING_APPROVAL')) out.push('SUBMIT');
  if (status === 'PENDING_APPROVAL' && canTransition(status, 'APPROVED')) out.push('APPROVE');
  if (status === 'PENDING_APPROVAL' && canTransition(status, 'DRAFT')) out.push('REJECT');
  if (canTransition(status, 'POSTED')) out.push('POST');
  if (canTransition(status, 'REVERSED')) out.push('REVERSE');
  return out;
}

export const PAYMENT_ACTION_PERMISSION: Record<DocumentAction, string> = {
  SUBMIT: 'treasury:payment:submit',
  APPROVE: 'treasury:payment:approve',
  REJECT: 'treasury:payment:approve',
  POST: 'treasury:payment:post',
  REVERSE: 'treasury:payment:reverse',
};

export function paymentActionPath(id: string, action: DocumentAction): string {
  return `/treasury/payments/${id}/${action.toLowerCase()}`;
}

export function paymentActionBody(
  action: DocumentAction,
  note: string,
): Record<string, string> | undefined {
  const text = note.trim();
  if (text.length === 0) {
    return undefined;
  }
  if (action === 'REVERSE') {
    return { reason: text };
  }
  if (action === 'APPROVE' || action === 'REJECT' || action === 'SUBMIT') {
    return { comment: text };
  }
  return undefined;
}


/* ------------------------------ Payment drafts ------------------------------ */

export interface PaymentDraft {
  paymentType: PaymentType;
  partnerId: string;
  bankCashAccountId: string;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  referenceNo: string;
  currencyCode: string;
  exchangeRate: string;
  amount: string;
  memo: string;
  /** Allocation amounts keyed by target document id (decimal strings, blank = none). */
  allocations: Record<string, string>;
  /**
   * Currency of the selected bank/cash account (set by the form). Used as the payload currency when
   * `currencyCode` is blank so the client filter and the API resolve the same currency.
   */
  accountCurrencyCode?: string;
}

export type PaymentDraftIssue =
  | 'PARTNER_REQUIRED'
  | 'ACCOUNT_REQUIRED'
  | 'DATE_REQUIRED'
  | 'AMOUNT_INVALID'
  | 'CURRENCY_INVALID'
  | 'RATE_INVALID'
  | 'ALLOCATION_INVALID'
  | 'ALLOCATION_EXCEEDS';

export function emptyPaymentDraft(paymentDate = ''): PaymentDraft {
  return {
    paymentType: 'RECEIPT',
    partnerId: '',
    bankCashAccountId: '',
    paymentDate,
    paymentMethod: 'BANK_TRANSFER',
    referenceNo: '',
    currencyCode: '',
    exchangeRate: '',
    amount: '',
    memo: '',
    allocations: {},
  };
}

export function draftFromPayment(p: PaymentEntry): PaymentDraft {
  const allocations: Record<string, string> = {};
  for (const a of p.allocations ?? []) {
    allocations[a.targetId] = roundMoney(a.allocatedAmount);
  }
  return {
    paymentType: p.paymentType,
    partnerId: p.partnerId,
    bankCashAccountId: p.bankCashAccountId,
    paymentDate: p.paymentDate,
    paymentMethod: p.paymentMethod,
    referenceNo: p.referenceNo ?? '',
    currencyCode: p.currencyCode ?? '',
    exchangeRate: p.exchangeRate ?? '',
    amount: roundMoney(p.amount),
    memo: p.memo ?? '',
    allocations,
  };
}

function allocationEntries(draft: PaymentDraft): Array<{ targetId: string; amount: string }> {
  return Object.entries(draft.allocations)
    .map(([targetId, amount]) => ({ targetId, amount: amount.trim() }))
    .filter((e) => e.amount.length > 0);
}

export function validatePaymentDraft(draft: PaymentDraft): PaymentDraftIssue[] {
  const issues = new Set<PaymentDraftIssue>();
  if (draft.partnerId.trim() === '') issues.add('PARTNER_REQUIRED');
  if (draft.bankCashAccountId.trim() === '') issues.add('ACCOUNT_REQUIRED');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.paymentDate.trim())) issues.add('DATE_REQUIRED');
  if (!isPositiveMoney(draft.amount)) issues.add('AMOUNT_INVALID');
  if (draft.currencyCode.trim() !== '' && !/^[A-Za-z]{3}$/.test(draft.currencyCode.trim())) {
    issues.add('CURRENCY_INVALID');
  }
  if (draft.exchangeRate.trim() !== '' && !isRateInput(draft.exchangeRate)) issues.add('RATE_INVALID');
  const entries = allocationEntries(draft);
  if (entries.some((e) => !isPositiveMoney(e.amount))) {
    issues.add('ALLOCATION_INVALID');
  } else if (isPositiveMoney(draft.amount)) {
    const totals = allocationTotals(
      draft.amount,
      entries.map((e) => ({ allocatedAmount: e.amount })),
    );
    if (totals.exceeds) issues.add('ALLOCATION_EXCEEDS');
  }
  return [...issues];
}

export function buildPaymentPayload(draft: PaymentDraft, mode: 'create' | 'update') {
  const targetType = targetTypeForPayment(draft.paymentType);
  const allocations = allocationEntries(draft)
    .filter((e) => isPositiveMoney(e.amount))
    .map((e) => ({ targetType, targetId: e.targetId, allocatedAmount: roundMoney(e.amount) }));
  const reference = draft.referenceNo.trim();
  const memo = draft.memo.trim();
  const currency = effectivePaymentCurrency(draft.currencyCode, draft.accountCurrencyCode);
  const rate = draft.exchangeRate.trim();
  const common = {
    partnerId: draft.partnerId,
    bankCashAccountId: draft.bankCashAccountId,
    paymentDate: draft.paymentDate.trim(),
    paymentMethod: draft.paymentMethod,
    currencyCode: currency === '' ? undefined : currency,
    exchangeRate: rate === '' ? undefined : rate,
    amount: roundMoney(draft.amount),
    allocations,
  };
  if (mode === 'create') {
    return {
      ...common,
      paymentType: draft.paymentType,
      referenceNo: reference === '' ? undefined : reference,
      memo: memo === '' ? undefined : memo,
    };
  }
  return {
    ...common,
    referenceNo: reference === '' ? null : reference,
    memo: memo === '' ? null : memo,
  };
}

/* --------------------------------- Platform -------------------------------- */

export function groupPermissionsByModule(
  permissions: ReadonlyArray<PlatformPermission>,
): Array<{ module: string; items: PlatformPermission[] }> {
  const map = new Map<string, PlatformPermission[]>();
  for (const perm of permissions) {
    const list = map.get(perm.module) ?? [];
    list.push(perm);
    map.set(perm.module, list);
  }
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([module, items]) => ({
      module,
      items: [...items].sort((a, b) => a.code.localeCompare(b.code)),
    }));
}

export function parseOptionList(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[\n,]/)) {
    const v = part.trim();
    if (v.length > 0) {
      seen.add(v);
    }
  }
  return [...seen];
}

export function isSnakeCaseKey(value: string): boolean {
  return /^[a-z][a-z0-9_]{1,62}$/.test(value.trim());
}

export function formatDateTime(value: string | null | undefined, locale: 'en' | 'ar'): string {
  if (!value) {
    return '';
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value;
  }
  return d.toLocaleString(locale === 'ar' ? 'ar-SA' : 'en-GB', { hour12: false });
}

export function previewSequenceNumber(
  prefix: string,
  branchCode: string,
  fiscalYear: number,
  nextNumber: number,
  padding: number,
): string {
  const pad = Math.max(1, Math.trunc(padding));
  const seq = String(Math.trunc(nextNumber)).padStart(pad, '0');
  const parts = [prefix.trim(), branchCode.trim(), String(fiscalYear), seq].filter((p) => p !== '');
  return parts.join('-');
}

export function isPositiveInteger(value: string): boolean {
  return /^[1-9]\d{0,8}$/.test(value.trim());
}

function parseLocalDate(date: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) {
    return null;
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const probe = new Date(y, mo - 1, d);
  if (probe.getFullYear() !== y || probe.getMonth() !== mo - 1 || probe.getDate() !== d) {
    return null;
  }
  return [y, mo, d];
}

/** Date-only filter value to the ISO instant of local midnight at the start of that day. */
export function startOfDayIso(date: string): string {
  const parts = parseLocalDate(date);
  return parts ? new Date(parts[0], parts[1] - 1, parts[2], 0, 0, 0, 0).toISOString() : date;
}

/** Date-only filter value to the ISO instant of the last local millisecond of that day. */
export function endOfDayIso(date: string): string {
  const parts = parseLocalDate(date);
  return parts ? new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 59, 999).toISOString() : date;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

/** Effective currency of a payment: explicit draft currency, else the bank/cash account's. */
export function effectivePaymentCurrency(
  draftCurrency: string,
  accountCurrency: string | null | undefined,
): string {
  const explicit = draftCurrency.trim().toUpperCase();
  if (/^[A-Z]{3}$/.test(explicit)) {
    return explicit;
  }
  return (accountCurrency ?? '').trim().toUpperCase();
}

/**
 * Keeps only documents whose currency equals the payment currency (all when the payment currency
 * is unknown). Documents without a currency are excluded when a currency filter applies.
 */
export function filterDocsByCurrency<T extends { currencyCode?: string | null }>(
  docs: ReadonlyArray<T>,
  currency: string,
): T[] {
  const wanted = currency.trim().toUpperCase();
  if (wanted === '') {
    return [...docs];
  }
  return docs.filter((d) => (d.currencyCode ?? '').trim().toUpperCase() === wanted);
}

/** Drops allocations whose document is not in the compatible set. */
export function pruneAllocations(
  allocations: Readonly<Record<string, string>>,
  compatibleIds: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, v] of Object.entries(allocations)) {
    if (compatibleIds.has(id)) {
      out[id] = v;
    }
  }
  return out;
}

/** Entity types accepted by CustomFieldsService.validateCustomData (exact, lowercase match). */
export const CUSTOM_FIELD_ENTITY_TYPES: ReadonlyArray<{ value: string; en: string; ar: string }> = [
  { value: 'sales_document', en: 'Sales document', ar: 'مستند مبيعات' },
  { value: 'purchase_document', en: 'Purchase document', ar: 'مستند مشتريات' },
  { value: 'partner', en: 'Partner', ar: 'طرف' },
  { value: 'item', en: 'Item', ar: 'صنف' },
  { value: 'payment_entry', en: 'Payment entry', ar: 'سند دفع/قبض' },
  { value: 'journal_entry', en: 'Journal entry', ar: 'قيد يومية' },
  { value: 'job_order', en: 'Job order', ar: 'أمر عمل' },
];

export function customFieldEntityLabel(value: string, locale: 'en' | 'ar'): string {
  const hit = CUSTOM_FIELD_ENTITY_TYPES.find((e) => e.value === value);
  return hit ? hit[locale] : value;
}
