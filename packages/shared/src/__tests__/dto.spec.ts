import { describe, expect, it } from 'vitest';
import {
  createJournalEntrySchema,
  createPaymentEntrySchema,
  createPurchaseDocumentSchema,
  createSalesDocumentSchema,
  decimalStringSchema,
  isoDateSchema,
  moneyStringSchema,
  nonNegativeDecimalSchema,
  nonNegativeMoneySchema,
  positiveDecimalSchema,
  stockAdjustmentSchema,
  stockTransferSchema,
  uuidSchema,
} from '../dto';

const UUID_1 = '10000000-0000-4000-8000-000000000001';
const UUID_2 = '10000000-0000-4000-8000-000000000002';
const UUID_3 = '10000000-0000-4000-8000-000000000003';

describe('@erp/shared Zod DTOs', () => {
  it('validates decimal strings, NUMERIC(19,4)/(19,6) bounds, and UUIDs', () => {
    expect(decimalStringSchema.safeParse('123.456789').success).toBe(true);
    expect(decimalStringSchema.safeParse('9999999999999.999999').success).toBe(true);
    expect(decimalStringSchema.safeParse('-9999999999999.999999').success).toBe(true);
    expect(decimalStringSchema.safeParse('123.4567891').success).toBe(false);
    expect(decimalStringSchema.safeParse('10000000000000').success).toBe(false);
    expect(decimalStringSchema.safeParse('-10000000000000.000000').success).toBe(false);

    expect(nonNegativeDecimalSchema.safeParse('9999999999999.999999').success).toBe(true);
    expect(nonNegativeDecimalSchema.safeParse('99999999999999.999999').success).toBe(false);
    expect(positiveDecimalSchema.safeParse('0.000001').success).toBe(true);
    expect(positiveDecimalSchema.safeParse('0.000000').success).toBe(false);
    expect(positiveDecimalSchema.safeParse('not-a-number').success).toBe(false);

    expect(moneyStringSchema.safeParse('999999999999999.9999').success).toBe(true);
    expect(moneyStringSchema.safeParse('-999999999999999.9999').success).toBe(true);
    expect(moneyStringSchema.safeParse('1000000000000000.0000').success).toBe(false);
    expect(nonNegativeMoneySchema.safeParse('999999999999999.9999').success).toBe(true);
    expect(nonNegativeMoneySchema.safeParse('9999999999999999.9999').success).toBe(false);
    expect(nonNegativeMoneySchema.safeParse('10.12345').success).toBe(false);

    expect(uuidSchema.safeParse(UUID_1).success).toBe(true);
    expect(uuidSchema.safeParse('not-a-uuid').success).toBe(false);
  });

  it('validates real calendar dates in isoDateSchema', () => {
    expect(isoDateSchema.safeParse('2024-02-29').success).toBe(true);
    expect(isoDateSchema.safeParse('2026-12-31').success).toBe(true);
    expect(isoDateSchema.safeParse('2026-02-30').success).toBe(false);
    expect(isoDateSchema.safeParse('2026-13-01').success).toBe(false);
    expect(isoDateSchema.safeParse('2026-00-10').success).toBe(false);
    expect(isoDateSchema.safeParse('2025-02-29').success).toBe(false);
    expect(isoDateSchema.safeParse('not-a-date').success).toBe(false);
  });

  it('enforces mutually exclusive debit/credit on journal lines', () => {
    const valid = createJournalEntrySchema.safeParse({
      postingDate: '2026-05-01',
      lines: [
        { accountId: UUID_1, debit: '100.0000', credit: '0.0000' },
        { accountId: UUID_2, debit: '0.0000', credit: '100.0000' },
      ],
    });
    expect(valid.success).toBe(true);

    const bothPositive = createJournalEntrySchema.safeParse({
      postingDate: '2026-05-01',
      lines: [
        { accountId: UUID_1, debit: '100.0000', credit: '10.0000' },
        { accountId: UUID_2, debit: '0.0000', credit: '90.0000' },
      ],
    });
    expect(bothPositive.success).toBe(false);

    const invalidNumberLine = createJournalEntrySchema.safeParse({
      postingDate: '2026-05-01',
      lines: [
        { accountId: UUID_1, debit: 'bad', credit: '0.0000' },
        { accountId: UUID_2, debit: '0.0000', credit: '100.0000' },
      ],
    });
    expect(invalidNumberLine.success).toBe(false);
  });

  it('validates sales and purchase document dates and rejects dueDate < docDate', () => {
    const validSale = createSalesDocumentSchema.safeParse({
      docType: 'INVOICE',
      partnerId: UUID_1,
      docDate: '2026-05-01',
      dueDate: '2026-05-01',
      lines: [
        {
          itemId: UUID_1,
          uomId: UUID_2,
          qty: '2.000000',
          unitPrice: '500.0000',
        },
      ],
    });
    expect(validSale.success).toBe(true);

    const invertedSaleDueDate = createSalesDocumentSchema.safeParse({
      docType: 'INVOICE',
      partnerId: UUID_1,
      docDate: '2026-05-10',
      dueDate: '2026-05-01',
      lines: [
        {
          itemId: UUID_1,
          uomId: UUID_2,
          qty: '2.000000',
          unitPrice: '500.0000',
        },
      ],
    });
    expect(invertedSaleDueDate.success).toBe(false);

    const invertedPurchaseDueDate = createPurchaseDocumentSchema.safeParse({
      docType: 'BILL',
      partnerId: UUID_1,
      docDate: '2026-05-10',
      dueDate: '2026-05-01',
      lines: [
        {
          itemId: UUID_1,
          uomId: UUID_2,
          qty: '1.000000',
          unitPrice: '200.0000',
        },
      ],
    });
    expect(invertedPurchaseDueDate.success).toBe(false);

    const validPurchaseNullDueDate = createPurchaseDocumentSchema.safeParse({
      docType: 'BILL',
      partnerId: UUID_1,
      docDate: '2026-05-10',
      dueDate: null,
      lines: [
        {
          itemId: UUID_1,
          uomId: UUID_2,
          qty: '1.000000',
          unitPrice: '200.0000',
        },
      ],
    });
    expect(validPurchaseNullDueDate.success).toBe(true);
  });

  it('rejects payment allocations exceeding payment amount and zero stock adjustments', () => {
    const validPayment = createPaymentEntrySchema.safeParse({
      paymentType: 'RECEIPT',
      partnerId: UUID_1,
      bankCashAccountId: UUID_2,
      paymentDate: '2026-05-10',
      amount: '100.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: UUID_1, allocatedAmount: '60.0000' },
        { targetType: 'SALES_INVOICE', targetId: UUID_3, allocatedAmount: '40.0000' },
      ],
    });
    expect(validPayment.success).toBe(true);

    const overAllocatedSingle = createPaymentEntrySchema.safeParse({
      paymentType: 'RECEIPT',
      partnerId: UUID_1,
      bankCashAccountId: UUID_2,
      paymentDate: '2026-05-10',
      amount: '100.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: UUID_1, allocatedAmount: '150.0000' },
      ],
    });
    expect(overAllocatedSingle.success).toBe(false);

    const overAllocatedMulti = createPaymentEntrySchema.safeParse({
      paymentType: 'PAYMENT',
      partnerId: UUID_1,
      bankCashAccountId: UUID_2,
      paymentDate: '2026-05-10',
      amount: '100.0000',
      allocations: [
        { targetType: 'SUPPLIER_BILL', targetId: UUID_1, allocatedAmount: '60.0000' },
        { targetType: 'SUPPLIER_BILL', targetId: UUID_3, allocatedAmount: '40.0001' },
      ],
    });
    expect(overAllocatedMulti.success).toBe(false);

    const zeroAdjustment = stockAdjustmentSchema.safeParse({
      warehouseId: UUID_1,
      postingDate: '2026-05-10',
      reason: 'Cycle count',
      lines: [{ itemId: UUID_2, qtyDelta: '0.000000' }],
    });
    expect(zeroAdjustment.success).toBe(false);

    const sameWarehouse = stockTransferSchema.safeParse({
      fromWarehouseId: UUID_1,
      toWarehouseId: UUID_1,
      postingDate: '2026-05-01',
      lines: [{ itemId: UUID_2, qty: '1.000000' }],
    });
    expect(sameWarehouse.success).toBe(false);
  });
});
