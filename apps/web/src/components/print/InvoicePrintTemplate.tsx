'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Printer } from 'lucide-react';
import { encodeZatcaTlvQr } from '@erp/shared/einvoice-qr';
import {
  formatMoneyDisplay,
  getDirection,
  pickLocalized,
  type ErpDictionary,
  type Locale,
} from '@/lib/i18n';

export interface PrintablePartyInfo {
  nameEn: string;
  nameAr: string;
  vatNumber?: string | null;
  commercialRegNo?: string | null;
  addressEn?: string | null;
  addressAr?: string | null;
  phone?: string | null;
}

export interface PrintableInvoiceLine {
  lineNo: number;
  sku?: string;
  descriptionEn: string;
  descriptionAr?: string;
  uomCode?: string;
  qty: string;
  unitPrice: string;
  discountAmount: string;
  taxAmount: string;
  lineTotal: string;
}

export interface PrintableInvoiceData {
  docType?: 'INVOICE' | 'CREDIT_NOTE' | 'ORDER';
  docNumber: string;
  issueDate: string;
  dueDate?: string | null;
  timestampIso: string;
  currencyCode: string;
  seller: PrintablePartyInfo;
  buyer: PrintablePartyInfo;
  lines: ReadonlyArray<PrintableInvoiceLine>;
  subtotal: string;
  discountAmount: string;
  taxTotal: string;
  grandTotal: string;
  qrPayload?: string | null;
  notes?: string | null;
}

export interface InvoicePrintTemplateProps {
  locale: Locale;
  dict: ErpDictionary;
  invoice: PrintableInvoiceData;
  qrDataUrl?: string;
  qrSvg?: string;
  onPrintClick?: () => void;
  showPrintButton?: boolean;
}

export function resolveInvoiceTlvPayload(
  invoice: PrintableInvoiceData,
  locale: Locale = 'en',
): string {
  const existing = invoice.qrPayload?.trim();
  if (existing && existing.length > 0) {
    return existing;
  }

  const sellerName =
    pickLocalized(locale, invoice.seller.nameEn, invoice.seller.nameAr) ||
    invoice.seller.nameEn?.trim() ||
    'Enterprise ERP';

  return encodeZatcaTlvQr({
    sellerName,
    vatNumber: invoice.seller.vatNumber?.trim() || '000000000000000',
    timestampIso: invoice.timestampIso,
    totalWithVat: invoice.grandTotal,
    vatTotal: invoice.taxTotal,
  });
}

export async function generateZatcaQrDataUrl(tlvPayload: string): Promise<string> {
  return QRCode.toDataURL(tlvPayload, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 144,
  });
}

export async function generateZatcaQrSvg(tlvPayload: string): Promise<string> {
  return QRCode.toString(tlvPayload, {
    type: 'svg',
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 144,
  });
}

function getDocumentHeading(
  docType: PrintableInvoiceData['docType'],
  dict: ErpDictionary,
): string {
  switch (docType) {
    case 'CREDIT_NOTE':
      return dict.print.creditNoteTitle;
    case 'ORDER':
      return dict.print.salesOrderTitle;
    default:
      return dict.print.taxInvoiceTitle;
  }
}

export function InvoicePrintTemplate({
  locale,
  dict,
  invoice,
  qrDataUrl,
  qrSvg,
  onPrintClick,
  showPrintButton = true,
}: InvoicePrintTemplateProps) {
  const dir = getDirection(locale);
  const tlvPayload = resolveInvoiceTlvPayload(invoice, locale);
  const [clientQrDataUrl, setClientQrDataUrl] = useState<string | undefined>(qrDataUrl);

  useEffect(() => {
    if (qrDataUrl || qrSvg) {
      setClientQrDataUrl(qrDataUrl);
      return;
    }

    let cancelled = false;
    void generateZatcaQrDataUrl(tlvPayload)
      .then((dataUrl) => {
        if (!cancelled) {
          setClientQrDataUrl(dataUrl);
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [qrDataUrl, qrSvg, tlvPayload]);

  const resolvedQrSrc = qrDataUrl ?? clientQrDataUrl;
  const sellerName = pickLocalized(locale, invoice.seller.nameEn, invoice.seller.nameAr);
  const buyerName = pickLocalized(locale, invoice.buyer.nameEn, invoice.buyer.nameAr);
  const sellerAddress = pickLocalized(
    locale,
    invoice.seller.addressEn,
    invoice.seller.addressAr,
  );
  const buyerAddress = pickLocalized(
    locale,
    invoice.buyer.addressEn,
    invoice.buyer.addressAr,
  );

  const handlePrint = () => {
    if (onPrintClick) {
      onPrintClick();
      return;
    }
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  };

  return (
    <div dir={dir} className="space-y-4">
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          .no-print { display: none !important; }
          .print-avoid-break { break-inside: avoid; page-break-inside: avoid; }
        }
      `}</style>

      {showPrintButton ? (
        <div className="flex justify-end no-print">
          <button
            type="button"
            onClick={handlePrint}
            className="inline-flex items-center gap-2 rounded-lg bg-erp-primary px-4 py-2 text-sm font-semibold text-white hover:bg-erp-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
          >
            <Printer className="h-4 w-4" aria-hidden="true" />
            <span>{dict.actions.print}</span>
          </button>
        </div>
      ) : null}

      <article
        dir={dir}
        data-qr-tlv={tlvPayload}
        className="mx-auto max-w-4xl rounded-xl border border-erp-border bg-white p-8 text-erp-ink shadow-sm print:border-0 print:p-0 print:shadow-none"
      >
        <header className="flex flex-wrap items-start justify-between gap-6 border-b border-erp-border pb-6">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wider text-erp-primary">
              {dict.common.appName}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-erp-ink">
              {getDocumentHeading(invoice.docType, dict)}
            </h1>
            <dl className="mt-3 space-y-1 text-sm">
              <div className="flex items-center gap-2">
                <dt className="font-medium text-erp-muted">{dict.print.invoiceNumber}:</dt>
                <dd className="font-mono font-semibold tabular-nums text-erp-ink">
                  {invoice.docNumber}
                </dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="font-medium text-erp-muted">{dict.print.issueDate}:</dt>
                <dd className="font-mono tabular-nums text-erp-ink">{invoice.issueDate}</dd>
              </div>
              {invoice.dueDate ? (
                <div className="flex items-center gap-2">
                  <dt className="font-medium text-erp-muted">{dict.print.dueDate}:</dt>
                  <dd className="font-mono tabular-nums text-erp-ink">{invoice.dueDate}</dd>
                </div>
              ) : null}
            </dl>
          </div>

          <div className="flex flex-col items-center rounded-lg border border-erp-border bg-slate-50/70 p-3 print-avoid-break">
            {resolvedQrSrc ? (
              <img
                src={resolvedQrSrc}
                width={136}
                height={136}
                alt={dict.print.scanQrLabel}
                className="h-[136px] w-[136px] rounded bg-white"
              />
            ) : qrSvg ? (
              <div
                aria-label={dict.print.scanQrLabel}
                className="h-[136px] w-[136px] bg-white"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : (
              <div className="flex h-[136px] w-[136px] items-center justify-center rounded border border-dashed border-slate-300 bg-white p-2 text-center font-mono text-[10px] text-slate-500 break-all">
                TLV QR
              </div>
            )}
            <p className="mt-2 max-w-[160px] text-center text-[11px] font-medium text-erp-muted">
              {dict.print.scanQrLabel}
            </p>
          </div>
        </header>

        <section className="mt-6 grid gap-4 sm:grid-cols-2 print-avoid-break">
          <div className="rounded-lg border border-erp-border bg-slate-50/60 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-erp-muted">
              {dict.print.sellerInfo}
            </h2>
            <p className="mt-1.5 text-sm font-bold text-erp-ink">{sellerName}</p>
            {invoice.seller.vatNumber ? (
              <p className="mt-1 text-xs text-slate-700">
                {dict.print.vatNumber}:{' '}
                <span className="font-mono tabular-nums">{invoice.seller.vatNumber}</span>
              </p>
            ) : null}
            {invoice.seller.commercialRegNo ? (
              <p className="mt-0.5 text-xs text-slate-700">
                {dict.print.commercialRegNo}:{' '}
                <span className="font-mono tabular-nums">
                  {invoice.seller.commercialRegNo}
                </span>
              </p>
            ) : null}
            {sellerAddress ? (
              <p className="mt-1 text-xs text-erp-muted">{sellerAddress}</p>
            ) : null}
          </div>

          <div className="rounded-lg border border-erp-border bg-slate-50/60 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-erp-muted">
              {dict.print.buyerInfo}
            </h2>
            <p className="mt-1.5 text-sm font-bold text-erp-ink">{buyerName}</p>
            {invoice.buyer.vatNumber ? (
              <p className="mt-1 text-xs text-slate-700">
                {dict.print.vatNumber}:{' '}
                <span className="font-mono tabular-nums">{invoice.buyer.vatNumber}</span>
              </p>
            ) : null}
            {invoice.buyer.commercialRegNo ? (
              <p className="mt-0.5 text-xs text-slate-700">
                {dict.print.commercialRegNo}:{' '}
                <span className="font-mono tabular-nums">
                  {invoice.buyer.commercialRegNo}
                </span>
              </p>
            ) : null}
            {buyerAddress ? (
              <p className="mt-1 text-xs text-erp-muted">{buyerAddress}</p>
            ) : null}
          </div>
        </section>

        <section className="mt-6 overflow-x-auto">
          <table className="min-w-full divide-y divide-erp-border text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-start text-xs font-semibold text-slate-700">
                  #
                </th>
                <th scope="col" className="px-3 py-2.5 text-start text-xs font-semibold text-slate-700">
                  {dict.print.itemDescription}
                </th>
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-700">
                  {dict.print.qty}
                </th>
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-700">
                  {dict.print.unitPrice}
                </th>
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-700">
                  {dict.print.discount}
                </th>
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-700">
                  {dict.print.taxAmount}
                </th>
                <th scope="col" className="px-3 py-2.5 text-end text-xs font-semibold text-slate-700">
                  {dict.print.lineTotal}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-erp-border">
              {invoice.lines.map((line) => (
                <tr key={`${line.lineNo}-${line.sku ?? ''}`}>
                  <td className="px-3 py-2.5 font-mono text-xs tabular-nums text-erp-muted">
                    {line.lineNo}
                  </td>
                  <td className="px-3 py-2.5 text-start text-erp-ink">
                    <p className="font-medium">
                      {pickLocalized(locale, line.descriptionEn, line.descriptionAr)}
                    </p>
                    {line.sku || line.uomCode ? (
                      <p className="text-xs text-erp-muted">
                        {[line.sku, line.uomCode].filter(Boolean).join(' • ')}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                    {line.qty}
                  </td>
                  <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                    {line.unitPrice}
                  </td>
                  <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                    {line.discountAmount}
                  </td>
                  <td className="px-3 py-2.5 text-end font-mono tabular-nums">
                    {line.taxAmount}
                  </td>
                  <td className="px-3 py-2.5 text-end font-mono font-semibold tabular-nums">
                    {line.lineTotal}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <footer className="mt-6 flex flex-wrap items-end justify-between gap-6 border-t border-erp-border pt-6 print-avoid-break">
          <div className="min-w-0 flex-1 space-y-3">
            {invoice.notes ? (
              <div className="text-xs text-erp-muted">
                <p className="font-semibold text-slate-700">{dict.fields.notes}</p>
                <p className="mt-0.5">{invoice.notes}</p>
              </div>
            ) : null}
            <div className="pt-4">
              <div className="w-48 border-b border-slate-400" />
              <p className="mt-1 text-xs font-medium text-erp-muted">
                {dict.print.authorizedSignature}
              </p>
            </div>
          </div>

          <div className="w-full max-w-xs space-y-2 rounded-lg border border-erp-border bg-slate-50/70 p-4 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-erp-muted">{dict.print.subtotal}</span>
              <span className="font-mono tabular-nums text-erp-ink">
                {formatMoneyDisplay(invoice.subtotal, locale, invoice.currencyCode)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-erp-muted">{dict.print.totalDiscount}</span>
              <span className="font-mono tabular-nums text-erp-ink">
                {formatMoneyDisplay(invoice.discountAmount, locale, invoice.currencyCode)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-erp-muted">{dict.print.totalVat}</span>
              <span className="font-mono tabular-nums text-erp-ink">
                {formatMoneyDisplay(invoice.taxTotal, locale, invoice.currencyCode)}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-erp-border pt-2 text-base font-bold">
              <span className="text-erp-ink">{dict.print.grandTotal}</span>
              <span className="font-mono tabular-nums text-erp-primary">
                {formatMoneyDisplay(invoice.grandTotal, locale, invoice.currencyCode)}
              </span>
            </div>
          </div>
        </footer>
      </article>
    </div>
  );
}
