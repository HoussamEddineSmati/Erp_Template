import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export const fiscalPeriodStatusEnum = pgEnum('fiscal_period_status', [
  'OPEN',
  'CLOSED',
  'LOCKED',
]);

export const companies = pgTable('companies', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: varchar('code', { length: 32 }).notNull().unique(),
  nameEn: varchar('name_en', { length: 200 }).notNull(),
  nameAr: varchar('name_ar', { length: 200 }).notNull(),
  taxNumber: varchar('tax_number', { length: 64 }),
  commercialRegNo: varchar('commercial_reg_no', { length: 64 }),
  baseCurrencyCode: varchar('base_currency_code', { length: 3 })
    .notNull()
    .default('SAR'),
  addressEn: text('address_en'),
  addressAr: text('address_ar'),
  phone: varchar('phone', { length: 64 }),
  email: varchar('email', { length: 160 }),
  allowNegativeStock: boolean('allow_negative_stock').notNull().default(false),
  settings: jsonb('settings')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const branches = pgTable(
  'branches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    isHeadquarters: boolean('is_headquarters').notNull().default(false),
    addressEn: text('address_en'),
    addressAr: text('address_ar'),
    phone: varchar('phone', { length: 64 }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_branches_company_code').on(t.companyId, t.code),
    index('idx_branches_company').on(t.companyId),
  ],
);

export const fiscalYears = pgTable(
  'fiscal_years',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    isClosed: boolean('is_closed').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_fiscal_years_company_code').on(t.companyId, t.code),
    check('chk_fiscal_years_dates', sql`${t.endDate} >= ${t.startDate}`),
  ],
);

export const fiscalPeriods = pgTable(
  'fiscal_periods',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    fiscalYearId: uuid('fiscal_year_id')
      .notNull()
      .references(() => fiscalYears.id, { onDelete: 'cascade' }),
    periodNumber: integer('period_number').notNull(),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    startDate: date('start_date').notNull(),
    endDate: date('end_date').notNull(),
    status: fiscalPeriodStatusEnum('status').notNull().default('OPEN'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_fiscal_periods_fy_num').on(t.fiscalYearId, t.periodNumber),
    uniqueIndex('uq_fiscal_periods_company_code').on(t.companyId, t.code),
    index('idx_fiscal_periods_company_dates').on(
      t.companyId,
      t.startDate,
      t.endDate,
    ),
    check('chk_fiscal_periods_dates', sql`${t.endDate} >= ${t.startDate}`),
  ],
);
