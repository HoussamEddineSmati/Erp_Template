import type { DocumentStatus, Locale } from '@erp/shared';

export interface PrintLineInput {
  lineNo: number;
  description: string;
  qty: string;
  unitPrice: string;
  discountAmount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface PrintDocumentInput {
  locale: Locale;
  docType: string;
  docNumber: string;
  sellerName: string;
  sellerNameAr?: string;
  vatNumber: string;
  commercialRegNo?: string;
  branchName?: string;
  buyerName?: string;
  buyerVatNumber?: string;
  timestampIso: string;
  issueDate?: string;
  dueDate?: string;
  currencyCode?: string;
  subtotal?: string;
  discountTotal?: string;
  vatTotal: string;
  totalWithVat: string;
  status?: DocumentStatus;
  notes?: string;
  qrPayload?: string;
  lines?: PrintLineInput[];
}

export interface RenderedPrintResult {
  html: string;
  qrPayload: string;
  qrDataUrl: string;
  qrSvg: string;
  locale: Locale;
  direction: 'ltr' | 'rtl';
}
