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
import { branches, companies, fiscalPeriods } from './org.schema';
import { users } from './iam.schema';
import { partners } from './master-data.schema';

export const accountTypeEnum = pgEnum('account_type', [
  'ASSET',
  'LIABILITY',
  'EQUITY',
  'REVENUE',
  'EXPENSE',
]);

export const normalBalanceEnum = pgEnum('normal_balance', ['DEBIT', 'CREDIT']);

export const journalStatusEnum = pgEnum('journal_status', [
  'POSTED',
  'REVERSED',
]);

export const currencies = pgTable('currencies', {
  code: varchar('code', { length: 3 }).primaryKey(),
  nameEn: varchar('name_en', { length: 120 }).notNull(),
  nameAr: varchar('name_ar', { length: 120 }).notNull(),
  symbol: varchar('symbol', { length: 16 }).notNull(),
  decimalPlaces: integer('decimal_places').notNull().default(2),
  isActive: boolean('is_active').notNull().default(true),
});

export const exchangeRates = pgTable(
  'exchange_rates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    fromCurrency: varchar('from_currency', { length: 3 })
      .notNull()
      .references(() => currencies.code, { onDelete: 'restrict' }),
    toCurrency: varchar('to_currency', { length: 3 })
      .notNull()
      .references(() => currencies.code, { onDelete: 'restrict' }),
    rate: numeric('rate', { precision: 19, scale: 6 }).notNull(),
    effectiveDate: date('effective_date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_exchange_rates_date').on(
      t.companyId,
      t.fromCurrency,
      t.toCurrency,
      t.effectiveDate,
    ),
    check('chk_exchange_rates_positive', sql`${t.rate} > 0`),
  ],
);

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    accountType: accountTypeEnum('account_type').notNull(),
    subType: varchar('sub_type', { length: 32 }),
    parentId: uuid('parent_id').references((): AnyPgColumn => accounts.id, {
      onDelete: 'restrict',
    }),
    isGroup: boolean('is_group').notNull().default(false),
    requiresPartner: boolean('requires_partner').notNull().default(false),
    normalBalance: normalBalanceEnum('normal_balance').notNull(),
    currencyCode: varchar('currency_code', { length: 3 }).references(
      () => currencies.code,
      { onDelete: 'restrict' },
    ),
    isSystem: boolean('is_system').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_accounts_company_code').on(t.companyId, t.code),
    index('idx_accounts_parent').on(t.companyId, t.parentId),
  ],
);

export const taxRates = pgTable(
  'tax_rates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    rate: numeric('rate', { precision: 19, scale: 6 }).notNull(),
    outputAccountId: uuid('output_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    inputAccountId: uuid('input_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_tax_rates_company_code').on(t.companyId, t.code),
    check('chk_tax_rates_non_negative', sql`${t.rate} >= 0`),
  ],
);

export const journalEntries = pgTable(
  'journal_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    fiscalPeriodId: uuid('fiscal_period_id')
      .notNull()
      .references(() => fiscalPeriods.id, { onDelete: 'restrict' }),
    entryNumber: varchar('entry_number', { length: 64 }).notNull(),
    postingDate: date('posting_date').notNull(),
    sourceModule: varchar('source_module', { length: 32 }).notNull(),
    sourceDocType: varchar('source_doc_type', { length: 64 }).notNull(),
    sourceDocId: uuid('source_doc_id').notNull(),
    sourceDocNumber: varchar('source_doc_number', { length: 64 }).notNull(),
    memo: text('memo'),
    status: journalStatusEnum('status').notNull().default('POSTED'),
    reversedByEntryId: uuid('reversed_by_entry_id').references(
      (): AnyPgColumn => journalEntries.id,
      { onDelete: 'restrict' },
    ),
    reversalOfEntryId: uuid('reversal_of_entry_id').references(
      (): AnyPgColumn => journalEntries.id,
      { onDelete: 'restrict' },
    ),
    totalDebit: numeric('total_debit', { precision: 19, scale: 4 }).notNull(),
    totalCredit: numeric('total_credit', { precision: 19, scale: 4 }).notNull(),
    customData: jsonb('custom_data')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    postedByUserId: uuid('posted_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    postedAt: timestamp('posted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_journal_entries_company_no').on(
      t.companyId,
      t.entryNumber,
    ),
    index('idx_journal_entries_posting_date').on(t.companyId, t.postingDate),
    // A journal entry can be reversed at most once (R2 m6): one contra per original.
    uniqueIndex('uq_journal_entries_reversal_of')
      .on(t.reversalOfEntryId)
      .where(sql`${t.reversalOfEntryId} IS NOT NULL`),
    index('idx_journal_entries_source').on(
      t.companyId,
      t.sourceDocType,
      t.sourceDocId,
    ),
    check(
      'chk_journal_entries_balanced',
      sql`${t.totalDebit} = ${t.totalCredit} AND ${t.totalDebit} >= 0`,
    ),
  ],
);

export const journalEntryLines = pgTable(
  'journal_entry_lines',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    journalEntryId: uuid('journal_entry_id')
      .notNull()
      .references(() => journalEntries.id, { onDelete: 'restrict' }),
    lineNo: integer('line_no').notNull(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    partnerId: uuid('partner_id').references((): AnyPgColumn => partners.id, {
      onDelete: 'restrict',
    }),
    costCenterCode: varchar('cost_center_code', { length: 32 }),
    description: text('description'),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR')
      .references(() => currencies.code, { onDelete: 'restrict' }),
    exchangeRate: numeric('exchange_rate', { precision: 19, scale: 6 })
      .notNull()
      .default('1.000000'),
    debit: numeric('debit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    credit: numeric('credit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    baseDebit: numeric('base_debit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    baseCredit: numeric('base_credit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
  },
  (t) => [
    uniqueIndex('uq_journal_lines_entry_line').on(t.journalEntryId, t.lineNo),
    index('idx_journal_lines_account').on(t.accountId),
    index('idx_journal_lines_partner').on(t.partnerId),
    check(
      'chk_journal_lines_doc_amounts',
      sql`${t.debit} >= 0 AND ${t.credit} >= 0 AND NOT (${t.debit} > 0 AND ${t.credit} > 0)`,
    ),
    check(
      'chk_journal_lines_base_amounts',
      sql`${t.baseDebit} >= 0 AND ${t.baseCredit} >= 0 AND NOT (${t.baseDebit} > 0 AND ${t.baseCredit} > 0)`,
    ),
  ],
);
