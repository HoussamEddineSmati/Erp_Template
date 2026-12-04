import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { decodeZatcaTlvQr } from '@erp/shared/einvoice-qr';
import { getDictionary } from '@/lib/i18n';
import {
  AuditTimelineDrawer,
  CustomFieldsSection,
  EditableLinesGrid,
  ErpDataTable,
  InvoicePrintTemplate,
  computeAuditFieldDiffs,
  computeGridTotals,
  finalizeCustomDecimalInput,
  isValidCustomDecimalString,
  sanitizeCustomDecimalInput,
  generateZatcaQrDataUrl,
  generateZatcaQrSvg,
  recomputeLine,
  resolveInvoiceTlvPayload,
  type EditableDocumentLine,
  type PrintableInvoiceData,
} from '@/components';

describe('ERP UI Kit: EditableLinesGrid, CustomFields, AuditDrawer, DataTable & Print QR', () => {
  it('computes exact decimal.js line and document totals without IEEE-754 float error', () => {
    const line1 = recomputeLine({
      key: 'l1',
      itemId: 'item-1',
      uomId: 'uom-1',
      description: 'Steel Rod',
      qty: '3',
      unitPrice: '100',
      discountAmount: '20',
      taxId: 'vat15',
      taxRatePercent: '15',
    });

    expect(line1.error).toBeUndefined();
    expect(line1.line.lineSubtotal).toBe('300.0000');
    expect(line1.line.taxableAmount).toBe('280.0000');
    expect(line1.line.taxAmount).toBe('42.0000');
    expect(line1.line.lineTotal).toBe('322.0000');

    const line2 = recomputeLine({
      key: 'l2',
      itemId: 'item-2',
      uomId: 'uom-1',
      description: 'Precision Seal',
      qty: '0.1',
      unitPrice: '0.2',
      discountAmount: '0',
      taxId: null,
      taxRatePercent: '0',
    });

    expect(line2.line.lineSubtotal).toBe('0.0200');
    expect(line2.line.lineTotal).toBe('0.0200');

    const lines: EditableDocumentLine[] = [line1.line, line2.line];
    const totals = computeGridTotals(lines);
    expect(totals).toEqual({
      subtotal: '300.0200',
      discountTotal: '20.0000',
      taxableTotal: '280.0200',
      taxTotal: '42.0000',
      grandTotal: '322.0200',
    });

    const dict = getDictionary('en');
    const html = renderToStaticMarkup(
      <EditableLinesGrid
        locale="en"
        dict={dict}
        lines={lines}
        onChange={() => undefined}
        items={[{ id: 'item-1', sku: 'STL-01', nameEn: 'Steel Rod', nameAr: 'قضيب حديد' }]}
        uoms={[{ id: 'uom-1', code: 'PCS', nameEn: 'Piece', nameAr: 'قطعة' }]}
        taxRates={[{ id: 'vat15', code: 'VAT15', nameEn: 'VAT 15%', nameAr: 'ضريبة 15%', ratePercent: '15' }]}
        currencyCode="SAR"
      />,
    );

    expect(html).toContain('322.0000');
    expect(html).toContain('SAR 322.0200');
  });

  it('renders CustomFieldsSection for case-insensitive field types and options fallbacks', () => {
    const arDict = getDictionary('ar');
    const html = renderToStaticMarkup(
      <CustomFieldsSection
        locale="ar"
        dict={arDict}
        definitions={[
          {
            id: 'cf1',
            fieldKey: 'project_code',
            fieldType: 'TEXT',
            labelEn: 'Project Code',
            labelAr: 'رمز المشروع',
            isRequired: true,
            sortOrder: 1,
          },
          {
            id: 'cf2',
            fieldKey: 'delivery_priority',
            fieldType: 'select',
            labelEn: 'Priority',
            labelAr: 'الأولوية',
            isRequired: false,
            options: ['STANDARD', 'URGENT'],
            sortOrder: 2,
          },
          {
            id: 'cf3',
            fieldKey: 'is_bonded',
            fieldType: 'BOOLEAN',
            labelEn: 'Bonded',
            labelAr: 'مخزون جمركي',
            isRequired: false,
            sortOrder: 3,
          },
        ]}
        value={{ project_code: 'PRJ-99', delivery_priority: 'URGENT', is_bonded: true }}
        onChange={() => undefined}
      />,
    );

    expect(html).toContain('dir="rtl"');
    expect(html).toContain('رمز المشروع');
    expect(html).toContain('الأولوية');
    expect(html).toContain('PRJ-99');
    expect(html).toContain('URGENT');
    expect(html).toContain('type="checkbox"');
  });

  it('keeps NUMBER/DECIMAL custom field values as exact decimal strings (no Number() precision loss)', () => {
    const big = '12345678901234567.123456789';
    expect(Number(big).toString()).not.toBe(big);
    expect(sanitizeCustomDecimalInput(big)).toBe(big);
    expect(sanitizeCustomDecimalInput('')).toBe('');
    expect(sanitizeCustomDecimalInput('-')).toBe('-');
    expect(sanitizeCustomDecimalInput('12.')).toBe('12.');
    expect(sanitizeCustomDecimalInput('-0.50')).toBe('-0.50');
    expect(sanitizeCustomDecimalInput('\u0661\u0662\u066b\u0665')).toBe('12.5');
    expect(sanitizeCustomDecimalInput('1e5')).toBeNull();
    expect(sanitizeCustomDecimalInput('1.2.3')).toBeNull();
    expect(sanitizeCustomDecimalInput('abc')).toBeNull();

    expect(isValidCustomDecimalString(big)).toBe(true);
    expect(isValidCustomDecimalString('-3')).toBe(true);
    expect(isValidCustomDecimalString('12.')).toBe(false);
    expect(isValidCustomDecimalString('.5')).toBe(false);
    expect(finalizeCustomDecimalInput('12.')).toBe('12');
    expect(finalizeCustomDecimalInput('.5')).toBe('0.5');
    expect(finalizeCustomDecimalInput('-')).toBe('');
    expect(finalizeCustomDecimalInput(big)).toBe(big);

    const html = renderToStaticMarkup(
      <CustomFieldsSection
        locale="en"
        dict={getDictionary('en')}
        definitions={[
          { id: 'n1', fieldKey: 'weight', fieldType: 'NUMBER', labelEn: 'Weight', labelAr: 'الوزن', isRequired: false, sortOrder: 1 },
        ]}
        value={{ weight: big }}
        onChange={() => undefined}
      />,
    );
    expect(html).toContain(`value="${big}"`);
    expect(html).not.toContain('type="number"');
    expect(html).toContain('inputMode="decimal"');
  });

  it('computes audit diffs and renders AuditTimelineDrawer anchored at end-0', () => {
    const diffs = computeAuditFieldDiffs(
      { status: 'DRAFT', grandTotal: '100.0000', unchanged: 'same' },
      { status: 'POSTED', grandTotal: '115.0000', unchanged: 'same' },
    );

    expect(diffs).toEqual([
      { key: 'grandTotal', before: '100.0000', after: '115.0000' },
      { key: 'status', before: 'DRAFT', after: 'POSTED' },
    ]);

    const dict = getDictionary('en');
    const html = renderToStaticMarkup(
      <AuditTimelineDrawer
        locale="en"
        dict={dict}
        open={true}
        onClose={() => undefined}
        entityLabel="INV-HQ-2026-00001"
        entries={[
          {
            id: 'aud-1',
            action: 'POST',
            entityType: 'SALES_INVOICE',
            entityId: 'doc-1',
            actorId: 'user-1',
            beforeData: { status: 'APPROVED' },
            afterData: { status: 'POSTED' },
            createdAt: '2026-11-29T10:00:00Z',
          },
        ]}
      />,
    );

    expect(html).toContain('end-0');
    expect(html).toContain('border-s');
    expect(html).toContain('APPROVED');
    expect(html).toContain('POSTED');
  });

  it('renders ErpDataTable with empty state and logical alignment', () => {
    const enDict = getDictionary('en');
    const html = renderToStaticMarkup(
      <ErpDataTable<{ id: string; code: string; total: string }>
        locale="en"
        dict={enDict}
        columns={[
          { key: 'code', header: 'Code', render: (r) => r.code },
          { key: 'total', header: 'Total', numeric: true, render: (r) => r.total },
        ]}
        rows={[]}
        getRowKey={(r) => r.id}
        onSearchChange={() => undefined}
        onPageChange={() => undefined}
      />,
    );

    expect(html).toContain(enDict.common.noData);
    expect(html).toContain('text-end');
    expect(html).toContain('ps-9 pe-3');
  });

  it('generates valid ZATCA TLV QR locally and renders bilingual RTL InvoicePrintTemplate', async () => {
    const invoice: PrintableInvoiceData = {
      docType: 'INVOICE',
      docNumber: 'INV-HQ-2026-00042',
      issueDate: '2026-11-29',
      dueDate: '2026-12-29',
      timestampIso: '2026-11-29T12:30:00Z',
      currencyCode: 'SAR',
      seller: {
        nameEn: 'Al-Noor Enterprise LLC',
        nameAr: 'شركة النور للمشاريع',
        vatNumber: '300011122200003',
        commercialRegNo: '1010555666',
        addressEn: 'Riyadh, KSA',
        addressAr: 'الرياض، المملكة العربية السعودية',
      },
      buyer: {
        nameEn: 'Horizon Retail',
        nameAr: 'أفق للتجزئة',
        vatNumber: '310022233300003',
      },
      lines: [
        {
          lineNo: 1,
          sku: 'SRV-100',
          descriptionEn: 'ERP Implementation',
          descriptionAr: 'تطبيق نظام تخطيط الموارد',
          uomCode: 'HRS',
          qty: '10.000000',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxAmount: '150.0000',
          lineTotal: '1150.0000',
        },
      ],
      subtotal: '1000.0000',
      discountAmount: '0.0000',
      taxTotal: '150.0000',
      grandTotal: '1150.0000',
    };

    const tlvBase64 = resolveInvoiceTlvPayload(invoice, 'ar');
    const decoded = decodeZatcaTlvQr(tlvBase64);
    expect(decoded[1]).toBe('شركة النور للمشاريع');
    expect(decoded[2]).toBe('300011122200003');
    expect(decoded[3]).toBe('2026-11-29T12:30:00Z');
    expect(decoded[4]).toBe('1150.0000');
    expect(decoded[5]).toBe('150.0000');

    const qrDataUrl = await generateZatcaQrDataUrl(tlvBase64);
    expect(qrDataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const qrSvg = await generateZatcaQrSvg(tlvBase64);
    expect(qrSvg).toContain('<svg');

    const arDict = getDictionary('ar');
    const html = renderToStaticMarkup(
      <InvoicePrintTemplate
        locale="ar"
        dict={arDict}
        invoice={invoice}
        qrDataUrl={qrDataUrl}
      />,
    );

    expect(html).toContain('dir="rtl"');
    expect(html).toContain(`data-qr-tlv="${tlvBase64}"`);
    expect(html).toContain('data:image/png;base64,');
    expect(html).toContain('@media print');
    expect(html).toContain(arDict.print.taxInvoiceTitle);
  });

  it('handles transient and invalid numeric inputs in EditableLinesGrid without throwing', () => {
    const dict = getDictionary('en');
    const invalidDiscounts = ['.', '-', '1,', '1,000', 'abc'];

    for (const raw of invalidDiscounts) {
      const result = recomputeLine({
        key: `bad-disc-${raw}`,
        itemId: 'item-1',
        uomId: 'uom-1',
        description: 'Steel Rod',
        qty: '2',
        unitPrice: '50',
        discountAmount: raw,
        taxId: 'vat15',
        taxRatePercent: '15',
      });

      expect(result.error).toBeDefined();
      expect(result.line.discountAmount).toBe(raw);
      expect(result.line.error).toBe(result.error);

      const totals = computeGridTotals([result.line]);
      expect(totals).toEqual({
        subtotal: '0.0000',
        discountTotal: '0.0000',
        taxableTotal: '0.0000',
        taxTotal: '0.0000',
        grandTotal: '0.0000',
      });

      const html = renderToStaticMarkup(
        <EditableLinesGrid
          locale="en"
          dict={dict}
          lines={[result.line]}
          onChange={() => undefined}
          items={[]}
          uoms={[]}
          taxRates={[]}
        />,
      );
      expect(html).toContain(raw);
      expect(html).toContain('role="alert"');
      expect(html).toContain('aria-invalid="true"');
    }

    for (const rawField of [
      { qty: '.', unitPrice: '10', taxRatePercent: '15' },
      { qty: '1', unitPrice: '-', taxRatePercent: '15' },
      { qty: '1', unitPrice: '10', taxRatePercent: 'abc' },
    ]) {
      const res = recomputeLine({
        key: 'bad-other',
        itemId: 'item-1',
        uomId: 'uom-1',
        description: 'Item',
        discountAmount: '0',
        taxId: null,
        ...rawField,
      });
      expect(res.error).toBeDefined();
      expect(() => computeGridTotals([res.line])).not.toThrow();
      expect(() =>
        renderToStaticMarkup(
          <EditableLinesGrid
            locale="en"
            dict={dict}
            lines={[res.line]}
            onChange={() => undefined}
            items={[]}
            uoms={[]}
            taxRates={[]}
          />,
        ),
      ).not.toThrow();
    }

    // Recovery: fixing invalid input clears error cleanly
    const recovered = recomputeLine({
      ...recomputeLine({
        key: 'rec-1',
        itemId: 'item-1',
        uomId: 'uom-1',
        description: 'Steel Rod',
        qty: '2',
        unitPrice: '50',
        discountAmount: '.',
        taxId: null,
        taxRatePercent: '0',
      }).line,
      discountAmount: '10',
    });
    expect(recovered.error).toBeUndefined();
    expect(recovered.line.error).toBeUndefined();
    expect(recovered.line.lineTotal).toBe('90.0000');
  });

  it('surfaces inline alert and keeps computeGridTotals consistent when discount exceeds lineSubtotal', () => {
    const valid = recomputeLine({
      key: 'l-valid',
      itemId: 'item-1',
      uomId: 'uom-1',
      description: 'Valid Line',
      qty: '1',
      unitPrice: '100',
      discountAmount: '10',
      taxId: null,
      taxRatePercent: '0',
    });

    const over = recomputeLine({
      key: 'l-over',
      itemId: 'item-1',
      uomId: 'uom-1',
      description: 'Over Discount',
      qty: '1',
      unitPrice: '19.99',
      discountAmount: '9999',
      taxId: 'vat15',
      taxRatePercent: '15',
    });

    expect(over.error).toContain('Discount cannot exceed line subtotal');
    expect(computeGridTotals([over.line])).toEqual({
      subtotal: '0.0000',
      discountTotal: '0.0000',
      taxableTotal: '0.0000',
      taxTotal: '0.0000',
      grandTotal: '0.0000',
    });

    const mixedTotals = computeGridTotals([valid.line, over.line]);
    expect(mixedTotals).toEqual({
      subtotal: '100.0000',
      discountTotal: '10.0000',
      taxableTotal: '90.0000',
      taxTotal: '0.0000',
      grandTotal: '90.0000',
    });

    // Manually constructed invalid row without pre-populated `error` still surfaces role="alert" & safe totals
    const manualInvalidRow: EditableDocumentLine = {
      key: 'manual-over',
      itemId: 'item-1',
      uomId: 'uom-1',
      description: 'Manual Over',
      qty: '1',
      unitPrice: '19.99',
      discountAmount: '9999',
      taxId: null,
      taxRatePercent: '0',
      lineSubtotal: '19.9900',
      taxableAmount: '0.0000',
      taxAmount: '0.0000',
      lineTotal: '0.0000',
    };
    expect(computeGridTotals([manualInvalidRow]).discountTotal).toBe('0.0000');

    const dict = getDictionary('en');
    const html = renderToStaticMarkup(
      <EditableLinesGrid
        locale="en"
        dict={dict}
        lines={[manualInvalidRow]}
        onChange={() => undefined}
        items={[]}
        uoms={[]}
        taxRates={[]}
      />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain('Discount cannot exceed line subtotal');
    expect(html).toContain('aria-invalid="true"');
  });

  it('falls back to Enterprise ERP in ZATCA TLV tag 1 when seller name is whitespace-only', () => {
    const tlv = resolveInvoiceTlvPayload(
      {
        docType: 'INVOICE',
        docNumber: 'INV-HQ-2026-00099',
        issueDate: '2026-11-29',
        timestampIso: '2026-11-29T12:00:00Z',
        currencyCode: 'SAR',
        seller: {
          nameEn: '   ',
          nameAr: '  ',
          vatNumber: '300011122200003',
        },
        buyer: {
          nameEn: 'Buyer Co',
          nameAr: 'شركة المشتري',
        },
        lines: [],
        subtotal: '100.0000',
        discountAmount: '0.0000',
        taxTotal: '15.0000',
        grandTotal: '115.0000',
      },
      'en',
    );
    const decoded = decodeZatcaTlvQr(tlv);
    expect(decoded[1]).toBe('Enterprise ERP');
  });

  it('ignores object key order in computeAuditFieldDiffs while detecting real nested diffs', () => {
    const noDiff = computeAuditFieldDiffs(
      {
        payload: { a: 1, b: 2, nested: { x: 10, y: 20 } },
        items: [{ z: 3, a: 1 }],
      },
      {
        items: [{ a: 1, z: 3 }],
        payload: { nested: { y: 20, x: 10 }, b: 2, a: 1 },
      },
    );
    expect(noDiff).toEqual([]);

    const realDiff = computeAuditFieldDiffs(
      { payload: { a: 1, b: 2 }, list: [1, 2] },
      { payload: { b: 3, a: 1 }, list: [2, 1] },
    );
    expect(realDiff).toEqual([
      { key: 'list', before: [1, 2], after: [2, 1] },
      { key: 'payload', before: { a: 1, b: 2 }, after: { b: 3, a: 1 } },
    ]);
  });
});
