import type { DocumentAction, DocumentStatus } from '@erp/shared/document-lifecycle';
import { compareDecimal, roundMoney, subMoney, toDecimal } from '@erp/shared/money';
import { CORE_PERMISSIONS } from '@erp/shared/permissions';
import type { ErpDictionary } from './i18n';
import { toDateOnly } from './format';
import {
  recomputeLine,
  type EditableDocumentLine,
} from '@/components/erp/EditableLinesGrid';

export type DocDomain = 'sales' | 'purchasing';

/** Permission required for each workflow step of one document type (mirrors the API guards). */
export interface DocPermissions {
  create: string;
  /** Permission the API checks on PATCH (differs from create for sales invoices / credit notes). */
  update: string;
  submit: string;
  approve: string;
  post: string;
  reverse: string;
}

export interface DocTypeConfig {
  domain: DocDomain;
  /** URL slug under /sales or /purchasing. */
  slug: string;
  /** API docType value. */
  docType: string;
  navKey: keyof ErpDictionary['nav'];
  readPermission: string;
  /** Custom-field / audit entity type used by the API. */
  entityType: 'sales_document' | 'purchase_document';
  supportsPrint: boolean;
  permissions: DocPermissions;
  /** API docTypes (same domain) valid as `sourceDocumentId`; empty = no source allowed. */
  sourceDocTypes: ReadonlyArray<string>;
  /** True when the UI must collect a source document before saving. */
  sourceRequired: boolean;
}

const S = CORE_PERMISSIONS.sales;
const P = CORE_PERMISSIONS.purchasing;

function allOf(code: string): DocPermissions {
  return { create: code, update: code, submit: code, approve: code, post: code, reverse: code };
}

const INVOICE_PERMISSIONS: DocPermissions = {
  create: S.invoiceCreate,
  update: S.invoiceUpdate,
  submit: S.invoiceSubmit,
  approve: S.invoiceApprove,
  post: S.invoicePost,
  reverse: S.invoiceReverse,
};

const BILL_PERMISSIONS: DocPermissions = {
  create: P.billCreate,
  update: P.billCreate,
  submit: P.billSubmit,
  approve: P.billApprove,
  post: P.billPost,
  reverse: P.billReverse,
};

export const SALES_DOC_TYPES: ReadonlyArray<DocTypeConfig> = [
  {
    domain: 'sales',
    slug: 'quotations',
    docType: 'QUOTATION',
    navKey: 'quotations',
    readPermission: 'sales:quotation:read',
    entityType: 'sales_document',
    supportsPrint: false,
    permissions: allOf(S.quotationCreate),
    sourceDocTypes: [],
    sourceRequired: false,
  },
  {
    domain: 'sales',
    slug: 'orders',
    docType: 'ORDER',
    navKey: 'salesOrders',
    readPermission: 'sales:order:read',
    entityType: 'sales_document',
    supportsPrint: false,
    permissions: allOf(S.orderCreate),
    sourceDocTypes: ['QUOTATION'],
    sourceRequired: false,
  },
  {
    domain: 'sales',
    slug: 'deliveries',
    docType: 'DELIVERY',
    navKey: 'deliveries',
    readPermission: 'sales:delivery:read',
    entityType: 'sales_document',
    supportsPrint: false,
    permissions: allOf(S.deliveryPost),
    sourceDocTypes: ['ORDER', 'QUOTATION'],
    sourceRequired: false,
  },
  {
    domain: 'sales',
    slug: 'invoices',
    docType: 'INVOICE',
    navKey: 'salesInvoices',
    readPermission: 'sales:invoice:read',
    entityType: 'sales_document',
    supportsPrint: true,
    permissions: INVOICE_PERMISSIONS,
    sourceDocTypes: ['DELIVERY', 'ORDER', 'QUOTATION'],
    sourceRequired: false,
  },
  {
    domain: 'sales',
    slug: 'credit-notes',
    docType: 'CREDIT_NOTE',
    navKey: 'creditNotes',
    readPermission: 'sales:invoice:read',
    entityType: 'sales_document',
    supportsPrint: true,
    permissions: INVOICE_PERMISSIONS,
    sourceDocTypes: ['INVOICE'],
    sourceRequired: true,
  },
];

export const PURCHASING_DOC_TYPES: ReadonlyArray<DocTypeConfig> = [
  {
    domain: 'purchasing',
    slug: 'orders',
    docType: 'ORDER',
    navKey: 'purchaseOrders',
    readPermission: 'purchasing:order:read',
    entityType: 'purchase_document',
    supportsPrint: false,
    permissions: { ...allOf(P.orderCreate), approve: P.orderApprove },
    sourceDocTypes: [],
    sourceRequired: false,
  },
  {
    domain: 'purchasing',
    slug: 'receipts',
    docType: 'RECEIPT',
    navKey: 'goodsReceipts',
    readPermission: 'purchasing:receipt:read',
    entityType: 'purchase_document',
    supportsPrint: false,
    permissions: allOf(P.receiptPost),
    sourceDocTypes: ['ORDER'],
    sourceRequired: false,
  },
  {
    domain: 'purchasing',
    slug: 'bills',
    docType: 'BILL',
    navKey: 'supplierBills',
    readPermission: 'purchasing:bill:read',
    entityType: 'purchase_document',
    supportsPrint: false,
    permissions: BILL_PERMISSIONS,
    sourceDocTypes: ['RECEIPT', 'ORDER'],
    sourceRequired: false,
  },
  {
    domain: 'purchasing',
    slug: 'debit-notes',
    docType: 'DEBIT_NOTE',
    navKey: 'debitNotes',
    readPermission: 'purchasing:bill:read',
    entityType: 'purchase_document',
    supportsPrint: false,
    permissions: BILL_PERMISSIONS,
    sourceDocTypes: ['BILL'],
    sourceRequired: true,
  },
];

/** Single printable-status rule: only POSTED documents can be printed / show a QR. */
export function isPrintableStatus(status: string | null | undefined): boolean {
  return status === 'POSTED';
}

/** Backend accepts either the sales print permission or the generic render permission. */
export function canPrintDocuments(can: (code: string) => boolean): boolean {
  return can(CORE_PERMISSIONS.sales.invoicePrint) || can(CORE_PERMISSIONS.printing.render);
}

export function findDocType(domain: DocDomain, slug: string): DocTypeConfig | undefined {
  const list = domain === 'sales' ? SALES_DOC_TYPES : PURCHASING_DOC_TYPES;
  return list.find((entry) => entry.slug === slug);
}

export function findDocTypeByApiType(
  domain: DocDomain,
  docType: string,
): DocTypeConfig | undefined {
  const list = domain === 'sales' ? SALES_DOC_TYPES : PURCHASING_DOC_TYPES;
  return list.find((entry) => entry.docType === docType);
}

export function documentActionPath(
  domain: DocDomain,
  id: string,
  action: DocumentAction,
): string {
  return `/${domain}/documents/${id}/${action.toLowerCase()}`;
}

export interface DocumentLineRecord {
  id: string;
  lineNo: number;
  itemId: string;
  uomId: string;
  description: string | null;
  qty: string;
  unitPrice: string;
  discountAmount: string;
  taxId: string | null;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

export interface CommercialDocumentRecord {
  id: string;
  docType: string;
  docNumber: string;
  status: DocumentStatus;
  branchId: string;
  partnerId: string;
  warehouseId: string | null;
  sourceDocumentId: string | null;
  docDate: string;
  dueDate: string | null;
  currencyCode: string;
  exchangeRate: string;
  subtotal: string;
  discountAmount: string;
  taxTotal: string;
  grandTotal: string;
  paidAmount: string;
  /** Amount settled by credit/debit notes; may be absent on older payloads (treated as 0). */
  creditedAmount?: string | null;
  notes: string | null;
  customData: Record<string, unknown> | null;
  qrPayload?: string | null;
  supplierInvoiceNo?: string | null;
  postedAt?: string | null;
  createdAt: string;
  lines?: DocumentLineRecord[];
}

/** Exchange rate required by the API for documents in the company base currency. */
export const BASE_CURRENCY_RATE = '1.000000';

/** Case-insensitive currency comparison; false when either side is unknown/blank. */
export function isBaseCurrency(currency: string | null | undefined, baseCurrency: string | null | undefined): boolean {
  const c = (currency ?? '').trim().toUpperCase();
  const b = (baseCurrency ?? '').trim().toUpperCase();
  return c !== '' && b !== '' && c === b;
}

/**
 * Open balance of an invoice/bill = grandTotal - paidAmount - creditedAmount (exact decimals,
 * missing creditedAmount = 0), never below zero.
 */
export function documentOpenBalance(
  doc: Pick<CommercialDocumentRecord, 'grandTotal' | 'paidAmount'> & { creditedAmount?: string | null },
): string {
  const credited = doc.creditedAmount && doc.creditedAmount.trim() !== '' ? doc.creditedAmount : '0';
  const rem = subMoney(subMoney(doc.grandTotal, doc.paidAmount), credited);
  return compareDecimal(rem, '0') > 0 ? rem : roundMoney('0');
}

/** True when the optional creditedAmount is present and non-zero. */
export function hasCreditedAmount(doc: { creditedAmount?: string | null }): boolean {
  const v = doc.creditedAmount;
  if (v === undefined || v === null || v.trim() === '') {
    return false;
  }
  try {
    return !toDecimal(v).isZero();
  } catch {
    return false;
  }
}

/** Credit / debit notes must use the currency of their source invoice / bill. */
export function isNoteDocType(docType: string): boolean {
  return docType === 'CREDIT_NOTE' || docType === 'DEBIT_NOTE';
}

/**
 * Currency + rate patch applied when a source is chosen on a credit/debit note: the note takes the
 * source currency (rate fixed at 1 in base currency, otherwise the source rate).
 */
export function sourceCurrencyPatch(
  docType: string,
  source: { currencyCode?: string | null; exchangeRate?: string | null } | undefined,
  baseCurrency: string | null | undefined,
): { currencyCode: string; exchangeRate: string } | null {
  const currency = (source?.currencyCode ?? '').trim().toUpperCase();
  if (!isNoteDocType(docType) || currency === '') {
    return null;
  }
  const inBase = isBaseCurrency(currency, baseCurrency);
  const sourceRate = (source?.exchangeRate ?? '').trim();
  return {
    currencyCode: currency,
    exchangeRate: inBase || sourceRate === '' ? BASE_CURRENCY_RATE : sourceRate,
  };
}

/** Invoice lines must come from the source delivery, bill lines from the source receipt. */
export function itemsRestrictedToSource(docType: string, sourceDocType: string | null | undefined): boolean {
  return (
    (docType === 'INVOICE' && sourceDocType === 'DELIVERY') ||
    (docType === 'BILL' && sourceDocType === 'RECEIPT')
  );
}

/** Lines (1-based positions) whose item is not on the source document lines. */
export function linesOutsideSource(
  lines: ReadonlyArray<Pick<EditableDocumentLine, 'itemId'>>,
  sourceLines: ReadonlyArray<Pick<DocumentLineRecord, 'itemId'>>,
): number[] {
  const allowed = new Set(sourceLines.map((l) => l.itemId));
  const out: number[] = [];
  lines.forEach((line, index) => {
    if (line.itemId !== '' && !allowed.has(line.itemId)) {
      out.push(index + 1);
    }
  });
  return out;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DocumentFormState {
  partnerId: string;
  warehouseId: string;
  docDate: string;
  dueDate: string;
  currencyCode: string;
  exchangeRate: string;
  notes: string;
  supplierInvoiceNo: string;
  customData: Record<string, unknown>;
  /** Source document (lineage) id; '' when none. */
  sourceDocumentId: string;
  lines: EditableDocumentLine[];
}

export type DocumentPayloadResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: 'partnerRequired' | 'linesRequired' | 'sourceRequired' };

function isLineComplete(line: EditableDocumentLine): boolean {
  if (line.itemId === '' || line.uomId === '' || line.error) {
    return false;
  }
  try {
    return toDecimal(line.qty.trim() === '' ? '0' : line.qty).gt(0);
  } catch {
    return false;
  }
}

/**
 * Converts the editor state to the API DTO body. Pure and decimal-safe: all
 * numeric values stay strings, nothing is parsed with Number().
 */
export function buildDocumentPayload(
  state: DocumentFormState,
  options: {
    domain: DocDomain;
    docType?: string;
    mode: 'create' | 'update';
    /** Set when the doc type needs a source document (credit / debit notes). */
    sourceRequired?: boolean;
    /**
     * Company base currency. When known and the document currency (blank = base) equals it, the
     * exchange rate is always sent as 1.000000 (the API rejects any other rate with 422).
     */
    baseCurrency?: string;
  },
): DocumentPayloadResult {
  if (state.partnerId === '') {
    return { ok: false, error: 'partnerRequired' };
  }
  if (options.sourceRequired && options.mode === 'create' && state.sourceDocumentId === '') {
    return { ok: false, error: 'sourceRequired' };
  }
  const completeLines = state.lines.filter(isLineComplete);
  if (completeLines.length === 0) {
    return { ok: false, error: 'linesRequired' };
  }

  const lines = completeLines.map((line) => {
    const description = line.description.trim();
    return {
      itemId: line.itemId,
      uomId: line.uomId,
      ...(description !== '' ? { description } : {}),
      qty: line.qty.trim(),
      unitPrice: line.unitPrice.trim() === '' ? '0.0000' : line.unitPrice.trim(),
      discountAmount:
        line.discountAmount.trim() === '' ? '0.0000' : line.discountAmount.trim(),
      taxId: line.taxId,
    };
  });

  const isUpdate = options.mode === 'update';
  const notes = state.notes.trim();
  const supplierInvoiceNo = state.supplierInvoiceNo.trim();
  const baseLocked = isBaseCurrency(
    state.currencyCode.trim() === '' ? options.baseCurrency : state.currencyCode,
    options.baseCurrency,
  );

  const payload: Record<string, unknown> = {
    ...(!isUpdate && options.docType ? { docType: options.docType } : {}),
    partnerId: state.partnerId,
    ...(state.sourceDocumentId !== '' ? { sourceDocumentId: state.sourceDocumentId } : {}),
    warehouseId: state.warehouseId === '' ? null : state.warehouseId,
    docDate: state.docDate,
    dueDate: state.dueDate === '' ? null : state.dueDate,
    ...(state.currencyCode.trim() !== ''
      ? { currencyCode: state.currencyCode.trim().toUpperCase() }
      : {}),
    ...(baseLocked
      ? { exchangeRate: BASE_CURRENCY_RATE }
      : state.exchangeRate.trim() !== ''
        ? { exchangeRate: state.exchangeRate.trim() }
        : {}),
    customData: state.customData,
    lines,
  };

  if (isUpdate) {
    payload.notes = notes === '' ? null : notes;
  } else if (notes !== '') {
    payload.notes = notes;
  }

  if (options.domain === 'purchasing') {
    if (isUpdate) {
      payload.supplierInvoiceNo = supplierInvoiceNo === '' ? null : supplierInvoiceNo;
    } else if (supplierInvoiceNo !== '') {
      payload.supplierInvoiceNo = supplierInvoiceNo;
    }
  }

  return { ok: true, payload };
}

/** Maps persisted API lines into grid lines (totals recomputed with decimal.js). */
export function recordLinesToEditable(
  lines: ReadonlyArray<DocumentLineRecord> | undefined,
): EditableDocumentLine[] {
  return (lines ?? []).map((line) =>
    recomputeLine({
      key: line.id,
      itemId: line.itemId,
      uomId: line.uomId,
      description: line.description ?? '',
      qty: line.qty,
      unitPrice: line.unitPrice,
      discountAmount: line.discountAmount,
      taxId: line.taxId,
      taxRatePercent: line.taxRate,
    }).line,
  );
}

export function recordToFormState(doc: CommercialDocumentRecord): DocumentFormState {
  return {
    partnerId: doc.partnerId,
    warehouseId: doc.warehouseId ?? '',
    docDate: toDateOnly(doc.docDate),
    dueDate: toDateOnly(doc.dueDate),
    currencyCode: doc.currencyCode,
    exchangeRate: doc.exchangeRate,
    notes: doc.notes ?? '',
    supplierInvoiceNo: doc.supplierInvoiceNo ?? '',
    customData: doc.customData ?? {},
    sourceDocumentId: doc.sourceDocumentId ?? '',
    lines: recordLinesToEditable(doc.lines),
  };
}

/**
 * Mirrors the API lineage rules (sales/purchasing `validateSourceDocumentLineage`):
 * same partner, not REVERSED, allowed source docType, and POSTED where required
 * (credit/debit note sources, delivery -> invoice, receipt -> bill).
 */
export function isEligibleSourceDocument(
  cfg: Pick<DocTypeConfig, 'docType' | 'sourceDocTypes'>,
  source: { docType: string; status: string; partnerId: string },
  partnerId: string,
): boolean {
  if (partnerId === '' || source.partnerId !== partnerId) {
    return false;
  }
  if (source.status === 'REVERSED' || !cfg.sourceDocTypes.includes(source.docType)) {
    return false;
  }
  const mustBePosted =
    cfg.docType === 'CREDIT_NOTE' ||
    cfg.docType === 'DEBIT_NOTE' ||
    (cfg.docType === 'INVOICE' && source.docType === 'DELIVERY') ||
    (cfg.docType === 'BILL' && source.docType === 'RECEIPT');
  return !mustBePosted || source.status === 'POSTED';
}
