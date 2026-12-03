import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import QRCode from 'qrcode';
import {
  and,
  asc,
  branches,
  companies,
  eq,
  partners,
  salesDocumentLines,
  salesDocuments,
} from '@erp/database';
import {
  encodeZatcaTlvQr,
  getDictionary,
  getDirection,
  type Locale,
} from '@erp/shared';
import type { RequestContextData } from '../../../common/context/request-context';
import { DRIZZLE_DB, type ErpDatabase } from '../../../common/db/drizzle.tokens';
import { assertRecordScope } from '../../../common/guards/scope.guard';
import type {
  PrintDocumentInput,
  RenderedPrintResult,
} from './printing.types';

function escapeHtml(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

@Injectable()
export class PrintingService {
  constructor(@Inject(DRIZZLE_DB) private readonly db: ErpDatabase) {}

  private resolveTitle(
    docType: string,
    dict: ReturnType<typeof getDictionary>,
  ): string {
    switch (docType.toUpperCase()) {
      case 'CREDIT_NOTE':
      case 'SCN':
        return dict.print.creditNoteTitle;
      case 'SALES_ORDER':
      case 'ORDER':
      case 'SO':
        return dict.print.salesOrderTitle;
      case 'PURCHASE_ORDER':
      case 'PO':
        return dict.print.purchaseOrderTitle;
      case 'JOURNAL_ENTRY':
      case 'JE':
        return dict.print.journalVoucherTitle;
      default:
        return dict.print.taxInvoiceTitle;
    }
  }

  async renderDocumentHtml(
    input: PrintDocumentInput,
  ): Promise<RenderedPrintResult> {
    const locale: Locale = input.locale;
    const direction = getDirection(locale);
    const dict = getDictionary(locale);

    let qrPayload: string;
    if (input.qrPayload && input.qrPayload.trim().length > 0) {
      qrPayload = input.qrPayload.trim();
    } else {
      const tlvFields: Array<[string, string]> = [
        ['sellerName', input.sellerName],
        ['vatNumber', input.vatNumber],
        ['timestampIso', input.timestampIso],
        ['totalWithVat', input.totalWithVat],
        ['vatTotal', input.vatTotal],
      ];
      for (const [field, value] of tlvFields) {
        const byteLen = Buffer.byteLength(value, 'utf8');
        if (byteLen === 0 || byteLen > 255) {
          throw new BadRequestException(
            `ZATCA TLV field '${field}' UTF-8 byte length (${byteLen}) must be between 1 and 255 bytes`,
          );
        }
      }
      try {
        qrPayload = encodeZatcaTlvQr({
          sellerName: input.sellerName,
          vatNumber: input.vatNumber,
          timestampIso: input.timestampIso,
          totalWithVat: input.totalWithVat,
          vatTotal: input.vatTotal,
        });
      } catch (err) {
        if (err instanceof RangeError) {
          throw new BadRequestException(err.message);
        }
        throw err;
      }
    }

    const [qrDataUrl, qrSvg] = await Promise.all([
      QRCode.toDataURL(qrPayload, {
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 160,
      }),
      QRCode.toString(qrPayload, {
        type: 'svg',
        errorCorrectionLevel: 'M',
        margin: 1,
        width: 160,
      }),
    ]);

    const title = this.resolveTitle(input.docType, dict);
    const currency = input.currencyCode ?? 'SAR';
    const issueDate = input.issueDate ?? input.timestampIso.slice(0, 10);
    const sellerDisplay =
      locale === 'ar' && input.sellerNameAr
        ? input.sellerNameAr
        : input.sellerName;
    const statusLabel = input.status
      ? dict.statuses[input.status]
      : dict.statuses.POSTED;

    const lines = input.lines ?? [];
    const linesHtml =
      lines.length > 0
        ? lines
            .map(
              (line) => `
          <tr>
            <td class="num">${line.lineNo}</td>
            <td>${escapeHtml(line.description)}</td>
            <td class="num">${escapeHtml(line.qty)}</td>
            <td class="num">${escapeHtml(line.unitPrice)}</td>
            <td class="num">${escapeHtml(line.discountAmount)}</td>
            <td class="num">${escapeHtml(line.taxAmount)}</td>
            <td class="num">${escapeHtml(line.lineTotal)}</td>
          </tr>`,
            )
            .join('\n')
        : `
          <tr>
            <td class="num">1</td>
            <td>${escapeHtml(title)} — ${escapeHtml(input.docNumber)}</td>
            <td class="num">1.000000</td>
            <td class="num">${escapeHtml(input.subtotal ?? input.totalWithVat)}</td>
            <td class="num">${escapeHtml(input.discountTotal ?? '0.0000')}</td>
            <td class="num">${escapeHtml(input.vatTotal)}</td>
            <td class="num">${escapeHtml(input.totalWithVat)}</td>
          </tr>`;

    const fontStack =
      locale === 'ar'
        ? "'Tahoma', 'Segoe UI', 'Arial', sans-serif"
        : "'Segoe UI', 'Helvetica Neue', Arial, sans-serif";

    const html = `<!DOCTYPE html>
<html lang="${locale}" dir="${direction}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} — ${escapeHtml(input.docNumber)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      font-family: ${fontStack};
      color: #0f172a;
      background: #ffffff;
      font-size: 13px;
      line-height: 1.5;
    }
    .sheet {
      max-width: 820px;
      margin: 0 auto;
      border: 1px solid #cbd5e1;
      padding: 24px;
      background: #ffffff;
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 16px;
      margin-bottom: 20px;
      gap: 16px;
    }
    .doc-title {
      font-size: 22px;
      font-weight: 700;
      margin: 0 0 6px 0;
    }
    .meta-line {
      color: #334155;
      margin: 2px 0;
    }
    .parties {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 20px;
    }
    .party-box {
      border: 1px solid #e2e8f0;
      padding: 12px;
      background: #f8fafc;
    }
    .party-box h3 {
      margin: 0 0 8px 0;
      font-size: 13px;
      text-transform: uppercase;
      color: #475569;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 20px;
    }
    th, td {
      border: 1px solid #cbd5e1;
      padding: 8px 10px;
      text-align: start;
    }
    th {
      background: #f1f5f9;
      font-weight: 600;
    }
    .num {
      text-align: end;
      font-variant-numeric: tabular-nums;
    }
    .footer-grid {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 24px;
      margin-top: 12px;
    }
    .qr-box {
      border: 1px solid #e2e8f0;
      padding: 10px;
      text-align: center;
      background: #ffffff;
    }
    .qr-caption {
      font-size: 11px;
      color: #475569;
      margin-top: 6px;
    }
    .totals {
      min-width: 280px;
      margin-inline-start: auto;
    }
    .totals td {
      border: 1px solid #e2e8f0;
    }
    .grand-row td {
      font-weight: 700;
      background: #f8fafc;
      font-size: 14px;
    }
    .signature-bar {
      margin-top: 28px;
      padding-top: 14px;
      border-top: 1px dashed #cbd5e1;
      display: flex;
      justify-content: space-between;
      color: #475569;
      font-size: 12px;
    }
    @media print {
      body { padding: 0; }
      .sheet { border: none; max-width: 100%; padding: 0; }
    }
  </style>
</head>
<body>
  <div class="sheet" data-qr-tlv="${escapeHtml(qrPayload)}">
    <header class="header">
      <div>
        <h1 class="doc-title">${escapeHtml(title)}</h1>
        <div class="meta-line"><strong>${escapeHtml(dict.print.invoiceNumber)}:</strong> ${escapeHtml(input.docNumber)}</div>
        <div class="meta-line"><strong>${escapeHtml(dict.print.issueDate)}:</strong> ${escapeHtml(issueDate)}</div>
        ${input.dueDate ? `<div class="meta-line"><strong>${escapeHtml(dict.print.dueDate)}:</strong> ${escapeHtml(input.dueDate)}</div>` : ''}
        <div class="meta-line"><strong>${escapeHtml(dict.common.status)}:</strong> ${escapeHtml(statusLabel)}</div>
      </div>
      <div>
        <div class="meta-line"><strong>${escapeHtml(sellerDisplay)}</strong></div>
        ${input.branchName ? `<div class="meta-line">${escapeHtml(dict.fields.branch)}: ${escapeHtml(input.branchName)}</div>` : ''}
        <div class="meta-line">${escapeHtml(dict.print.vatNumber)}: ${escapeHtml(input.vatNumber)}</div>
        ${input.commercialRegNo ? `<div class="meta-line">${escapeHtml(dict.print.commercialRegNo)}: ${escapeHtml(input.commercialRegNo)}</div>` : ''}
      </div>
    </header>

    <section class="parties">
      <div class="party-box">
        <h3>${escapeHtml(dict.print.sellerInfo)}</h3>
        <div>${escapeHtml(sellerDisplay)}</div>
        <div>${escapeHtml(dict.print.vatNumber)}: ${escapeHtml(input.vatNumber)}</div>
      </div>
      <div class="party-box">
        <h3>${escapeHtml(dict.print.buyerInfo)}</h3>
        <div>${escapeHtml(input.buyerName ?? '-')}</div>
        ${input.buyerVatNumber ? `<div>${escapeHtml(dict.print.vatNumber)}: ${escapeHtml(input.buyerVatNumber)}</div>` : ''}
      </div>
    </section>

    <table>
      <thead>
        <tr>
          <th class="num">#</th>
          <th>${escapeHtml(dict.print.itemDescription)}</th>
          <th class="num">${escapeHtml(dict.print.qty)}</th>
          <th class="num">${escapeHtml(dict.print.unitPrice)}</th>
          <th class="num">${escapeHtml(dict.print.discount)}</th>
          <th class="num">${escapeHtml(dict.print.taxAmount)}</th>
          <th class="num">${escapeHtml(dict.print.lineTotal)} (${escapeHtml(currency)})</th>
        </tr>
      </thead>
      <tbody>
        ${linesHtml}
      </tbody>
    </table>

    <section class="footer-grid">
      <div class="qr-box">
        <img src="${qrDataUrl}" alt="ZATCA TLV QR" width="140" height="140" />
        <div class="qr-caption">${escapeHtml(dict.print.scanQrLabel)}</div>
      </div>

      <table class="totals">
        <tbody>
          <tr>
            <td>${escapeHtml(dict.print.subtotal)}</td>
            <td class="num">${escapeHtml(input.subtotal ?? input.totalWithVat)} ${escapeHtml(currency)}</td>
          </tr>
          <tr>
            <td>${escapeHtml(dict.print.totalDiscount)}</td>
            <td class="num">${escapeHtml(input.discountTotal ?? '0.0000')} ${escapeHtml(currency)}</td>
          </tr>
          <tr>
            <td>${escapeHtml(dict.print.totalVat)}</td>
            <td class="num">${escapeHtml(input.vatTotal)} ${escapeHtml(currency)}</td>
          </tr>
          <tr class="grand-row">
            <td>${escapeHtml(dict.print.grandTotal)}</td>
            <td class="num">${escapeHtml(input.totalWithVat)} ${escapeHtml(currency)}</td>
          </tr>
        </tbody>
      </table>
    </section>

    ${input.notes ? `<p><strong>${escapeHtml(dict.fields.notes)}:</strong> ${escapeHtml(input.notes)}</p>` : ''}

    <footer class="signature-bar">
      <span>${escapeHtml(dict.print.authorizedSignature)}: ______________________</span>
      <span>${escapeHtml(dict.print.pageOf)} 1 / 1</span>
    </footer>
  </div>
</body>
</html>`;

    return {
      html,
      qrPayload,
      qrDataUrl,
      qrSvg,
      locale,
      direction,
    };
  }

  async renderSalesDocumentHtml(
    ctx: RequestContextData,
    documentId: string,
    locale: Locale,
  ): Promise<RenderedPrintResult> {
    const [doc] = await this.db
      .select()
      .from(salesDocuments)
      .where(
        and(
          eq(salesDocuments.id, documentId),
          eq(salesDocuments.companyId, ctx.companyId),
        ),
      )
      .limit(1);

    if (!doc) {
      throw new NotFoundException('Sales document not found');
    }

    assertRecordScope(ctx, {
      companyId: doc.companyId,
      branchId: doc.branchId,
      createdByUserId: doc.createdByUserId,
    });

    const [[company], [branch], [partner], lines] = await Promise.all([
      this.db
        .select()
        .from(companies)
        .where(eq(companies.id, doc.companyId))
        .limit(1),
      this.db
        .select()
        .from(branches)
        .where(eq(branches.id, doc.branchId))
        .limit(1),
      this.db
        .select()
        .from(partners)
        .where(eq(partners.id, doc.partnerId))
        .limit(1),
      this.db
        .select()
        .from(salesDocumentLines)
        .where(eq(salesDocumentLines.documentId, doc.id))
        .orderBy(asc(salesDocumentLines.lineNo)),
    ]);

    const sellerName = company?.nameEn ?? 'ERP Company';
    const sellerNameAr = company?.nameAr ?? sellerName;
    const vatNumber = company?.taxNumber ?? '300000000000003';
    const timestampIso = (doc.postedAt ?? doc.createdAt).toISOString();

    return this.renderDocumentHtml({
      locale,
      docType: doc.docType,
      docNumber: doc.docNumber,
      sellerName,
      sellerNameAr,
      vatNumber,
      commercialRegNo: company?.commercialRegNo ?? undefined,
      branchName: locale === 'ar' ? branch?.nameAr : branch?.nameEn,
      buyerName: locale === 'ar' ? partner?.nameAr : partner?.nameEn,
      buyerVatNumber: partner?.taxNumber ?? undefined,
      timestampIso,
      issueDate: doc.docDate,
      dueDate: doc.dueDate ?? undefined,
      currencyCode: doc.currencyCode,
      subtotal: doc.subtotal,
      discountTotal: doc.discountAmount,
      vatTotal: doc.taxTotal,
      totalWithVat: doc.grandTotal,
      status: doc.status,
      notes: doc.notes ?? undefined,
      qrPayload: doc.qrPayload ?? undefined,
      lines: lines.map((line) => ({
        lineNo: line.lineNo,
        description: line.description ?? `Line ${line.lineNo}`,
        qty: line.qty,
        unitPrice: line.unitPrice,
        discountAmount: line.discountAmount,
        taxAmount: line.taxAmount,
        lineTotal: line.lineTotal,
      })),
    });
  }
}
