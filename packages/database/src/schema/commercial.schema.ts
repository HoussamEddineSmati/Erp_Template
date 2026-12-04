import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { branches, companies } from './org.schema';
import { users } from './iam.schema';
import { accounts, journalEntries, taxRates } from './accounting.schema';
import { items, partners, unitsOfMeasure } from './master-data.schema';
import { warehouses } from './inventory.schema';

export const documentStatusEnum = pgEnum('document_status', [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'POSTED',
  'REVERSED',
]);

export const salesDocTypeEnum = pgEnum('sales_doc_type', [
  'QUOTATION',
  'ORDER',
  'DELIVERY',
  'INVOICE',
  'CREDIT_NOTE',
]);

export const purchaseDocTypeEnum = pgEnum('purchase_doc_type', [
  'ORDER',
  'RECEIPT',
  'BILL',
  'DEBIT_NOTE',
]);

export const bankCashTypeEnum = pgEnum('bank_cash_type', ['BANK', 'CASH']);

export const paymentTypeEnum = pgEnum('payment_type', ['RECEIPT', 'PAYMENT']);

export const paymentMethodEnum = pgEnum('payment_method', [
  'CASH',
  'BANK_TRANSFER',
  'CHEQUE',
  'CARD',
]);

export const paymentTargetTypeEnum = pgEnum('payment_target_type', [
  'SALES_INVOICE',
  'SUPPLIER_BILL',
]);

export const salesDocuments = pgTable(
  'sales_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    docType: salesDocTypeEnum('doc_type').notNull(),
    docNumber: varchar('doc_number', { length: 64 }).notNull(),
    sourceDocumentId: uuid('source_document_id').references(
      (): AnyPgColumn => salesDocuments.id,
      { onDelete: 'restrict' },
    ),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, {
      onDelete: 'restrict',
    }),
    docDate: date('doc_date').notNull(),
    dueDate: date('due_date'),
    status: documentStatusEnum('status').notNull().default('DRAFT'),
    currentWorkflowStep: integer('current_workflow_step').notNull().default(0),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR'),
    exchangeRate: numeric('exchange_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('1.000000'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    taxTotal: numeric('tax_total', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    grandTotal: numeric('grand_total', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    paidAmount: numeric('paid_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    creditedAmount: numeric('credited_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    qrPayload: text('qr_payload'),
    journalEntryId: uuid('journal_entry_id').references(
      () => journalEntries.id,
      { onDelete: 'restrict' },
    ),
    reversedByDocumentId: uuid('reversed_by_document_id').references(
      (): AnyPgColumn => salesDocuments.id,
      { onDelete: 'restrict' },
    ),
    notes: text('notes'),
    customData: jsonb('custom_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_sales_docs_company_no').on(t.companyId, t.docNumber),
    index('idx_sales_docs_partner').on(t.companyId, t.partnerId, t.docType),
    // child lookups (credit note -> invoice, invoice -> delivery, ...): listPostedChildren
    index('idx_sales_docs_source').on(t.companyId, t.sourceDocumentId, t.status),
    index('idx_sales_docs_branch_status').on(
      t.companyId,
      t.branchId,
      t.status,
      t.docDate,
    ),
  ],
);

export const salesDocumentLines = pgTable(
  'sales_document_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => salesDocuments.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    uomId: uuid('uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    description: text('description'),
    qty: numeric('qty', { precision: 19, scale: 6 }).notNull(),
    baseQty: numeric('base_qty', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 4 }).notNull(),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    taxId: uuid('tax_id').references(() => taxRates.id, {
      onDelete: 'restrict',
    }),
    taxRate: numeric('tax_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('0.000000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [
    uniqueIndex('uq_sales_lines_doc_line').on(t.documentId, t.lineNo),
    check(
      'chk_sales_lines_positive',
      sql`${t.qty} > 0 AND ${t.baseQty} > 0 AND ${t.unitPrice} >= 0`,
    ),
  ],
);

export const purchaseDocuments = pgTable(
  'purchase_documents',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    docType: purchaseDocTypeEnum('doc_type').notNull(),
    docNumber: varchar('doc_number', { length: 64 }).notNull(),
    supplierInvoiceNo: varchar('supplier_invoice_no', { length: 64 }),
    sourceDocumentId: uuid('source_document_id').references(
      (): AnyPgColumn => purchaseDocuments.id,
      { onDelete: 'restrict' },
    ),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, {
      onDelete: 'restrict',
    }),
    docDate: date('doc_date').notNull(),
    dueDate: date('due_date'),
    status: documentStatusEnum('status').notNull().default('DRAFT'),
    currentWorkflowStep: integer('current_workflow_step').notNull().default(0),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR'),
    exchangeRate: numeric('exchange_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('1.000000'),
    subtotal: numeric('subtotal', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    taxTotal: numeric('tax_total', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    grandTotal: numeric('grand_total', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    paidAmount: numeric('paid_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    creditedAmount: numeric('credited_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0'),
    journalEntryId: uuid('journal_entry_id').references(
      () => journalEntries.id,
      { onDelete: 'restrict' },
    ),
    reversedByDocumentId: uuid('reversed_by_document_id').references(
      (): AnyPgColumn => purchaseDocuments.id,
      { onDelete: 'restrict' },
    ),
    notes: text('notes'),
    customData: jsonb('custom_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_purchase_docs_company_no').on(t.companyId, t.docNumber),
    index('idx_purchase_docs_partner').on(t.companyId, t.partnerId, t.docType),
    // child lookups (debit note -> bill, bill -> receipt, ...): listPostedChildren
    index('idx_purchase_docs_source').on(
      t.companyId,
      t.sourceDocumentId,
      t.status,
    ),
    index('idx_purchase_docs_branch_status').on(
      t.companyId,
      t.branchId,
      t.status,
      t.docDate,
    ),
  ],
);

export const purchaseDocumentLines = pgTable(
  'purchase_document_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => purchaseDocuments.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    uomId: uuid('uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    description: text('description'),
    qty: numeric('qty', { precision: 19, scale: 6 }).notNull(),
    baseQty: numeric('base_qty', { precision: 19, scale: 6 }).notNull(),
    unitPrice: numeric('unit_price', { precision: 19, scale: 4 }).notNull(),
    discountAmount: numeric('discount_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    taxId: uuid('tax_id').references(() => taxRates.id, {
      onDelete: 'restrict',
    }),
    taxRate: numeric('tax_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('0.000000'),
    taxAmount: numeric('tax_amount', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    lineTotal: numeric('line_total', { precision: 19, scale: 4 }).notNull(),
  },
  (t) => [
    uniqueIndex('uq_purchase_lines_doc_line').on(t.documentId, t.lineNo),
    check(
      'chk_purchase_lines_positive',
      sql`${t.qty} > 0 AND ${t.baseQty} > 0 AND ${t.unitPrice} >= 0`,
    ),
  ],
);

export const bankCashAccounts = pgTable(
  'bank_cash_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    accountType: bankCashTypeEnum('account_type').notNull(),
    glAccountId: uuid('gl_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR'),
    bankName: varchar('bank_name', { length: 200 }),
    iban: varchar('iban', { length: 64 }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('uq_bank_cash_company_code').on(t.companyId, t.code)],
);

export const paymentEntries = pgTable(
  'payment_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    docNumber: varchar('doc_number', { length: 64 }).notNull(),
    paymentType: paymentTypeEnum('payment_type').notNull(),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id, { onDelete: 'restrict' }),
    bankCashAccountId: uuid('bank_cash_account_id')
      .notNull()
      .references(() => bankCashAccounts.id, { onDelete: 'restrict' }),
    paymentDate: date('payment_date').notNull(),
    paymentMethod: paymentMethodEnum('payment_method')
      .notNull()
      .default('BANK_TRANSFER'),
    referenceNo: varchar('reference_no', { length: 64 }),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR'),
    exchangeRate: numeric('exchange_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('1.000000'),
    amount: numeric('amount', { precision: 19, scale: 4 }).notNull(),
    baseAmount: numeric('base_amount', { precision: 19, scale: 4 }).notNull(),
    status: documentStatusEnum('status').notNull().default('DRAFT'),
    currentWorkflowStep: integer('current_workflow_step').notNull().default(0),
    journalEntryId: uuid('journal_entry_id').references(
      () => journalEntries.id,
      { onDelete: 'restrict' },
    ),
    reversedByPaymentId: uuid('reversed_by_payment_id').references(
      (): AnyPgColumn => paymentEntries.id,
      { onDelete: 'restrict' },
    ),
    memo: text('memo'),
    customData: jsonb('custom_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    postedByUserId: uuid('posted_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    postedAt: timestamp('posted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_payments_company_no').on(t.companyId, t.docNumber),
    index('idx_payments_partner').on(
      t.companyId,
      t.partnerId,
      t.paymentDate,
    ),
  ],
);

export const paymentAllocations = pgTable(
  'payment_allocations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentEntryId: uuid('payment_entry_id')
      .notNull()
      .references(() => paymentEntries.id, { onDelete: 'cascade' }),
    targetType: paymentTargetTypeEnum('target_type').notNull(),
    targetId: uuid('target_id').notNull(),
    allocatedAmount: numeric('allocated_amount', {
      precision: 19,
      scale: 4,
    }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_payment_alloc_target').on(
      t.paymentEntryId,
      t.targetType,
      t.targetId,
    ),
    index('idx_payment_alloc_target_lookup').on(t.targetType, t.targetId),
    check('chk_payment_alloc_positive', sql`${t.allocatedAmount} > 0`),
  ],
);
