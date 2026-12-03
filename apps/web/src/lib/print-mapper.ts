import type {
  PrintableInvoiceData,
  PrintableInvoiceLine,
  PrintablePartyInfo,
} from '@/components/print/InvoicePrintTemplate';
import type { CommercialDocumentRecord } from './documents';
import { toDateOnly } from './format';

export interface PrintCompany {
  nameEn: string;
  nameAr: string;
  taxNumber?: string | null;
  commercialRegNo?: string | null;
  addressEn?: string | null;
  addressAr?: string | null;
  phone?: string | null;
}

export interface PrintPartner {
  nameEn: string;
  nameAr: string;
  taxNumber?: string | null;
  addressEn?: string | null;
  addressAr?: string | null;
  phone?: string | null;
}

export interface PrintItemRef {
  id: string;
  sku?: string;
  nameEn: string;
  nameAr: string;
}

export interface PrintUomRef {
  id: string;
  code: string;
}

function toParty(source: PrintCompany | PrintPartner | null | undefined): PrintablePartyInfo {
  return {
    nameEn: source?.nameEn ?? '',
    nameAr: source?.nameAr ?? '',
    vatNumber: source?.taxNumber ?? null,
    commercialRegNo: (source as PrintCompany | null | undefined)?.commercialRegNo ?? null,
    addressEn: source?.addressEn ?? null,
    addressAr: source?.addressAr ?? null,
    phone: source?.phone ?? null,
  };
}

/** Maps a persisted sales document (+ lookups) to the print template contract. Strings only. */
export function buildPrintableInvoice(input: {
  doc: CommercialDocumentRecord;
  company: PrintCompany | null | undefined;
  partner: PrintPartner | null | undefined;
  items: ReadonlyArray<PrintItemRef>;
  uoms: ReadonlyArray<PrintUomRef>;
}): PrintableInvoiceData {
  const { doc, company, partner, items, uoms } = input;

  const lines: PrintableInvoiceLine[] = (doc.lines ?? []).map((line) => {
    const item = items.find((it) => it.id === line.itemId);
    const description = line.description?.trim();
    return {
      lineNo: line.lineNo,
      sku: item?.sku,
      descriptionEn: description || item?.nameEn || '',
      descriptionAr: item?.nameAr,
      uomCode: uoms.find((u) => u.id === line.uomId)?.code,
      qty: line.qty,
      unitPrice: line.unitPrice,
      discountAmount: line.discountAmount,
      taxAmount: line.taxAmount,
      lineTotal: line.lineTotal,
    };
  });

  const stamp = doc.postedAt ?? doc.createdAt;
  const parsed = new Date(stamp);
  const timestampIso = Number.isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();

  return {
    docType: doc.docType === 'CREDIT_NOTE' ? 'CREDIT_NOTE' : 'INVOICE',
    docNumber: doc.docNumber,
    issueDate: toDateOnly(doc.docDate),
    dueDate: doc.dueDate ? toDateOnly(doc.dueDate) : null,
    timestampIso,
    currencyCode: doc.currencyCode,
    seller: toParty(company),
    buyer: toParty(partner),
    lines,
    subtotal: doc.subtotal,
    discountAmount: doc.discountAmount,
    taxTotal: doc.taxTotal,
    grandTotal: doc.grandTotal,
    qrPayload: doc.qrPayload ?? null,
    notes: doc.notes,
  };
}
