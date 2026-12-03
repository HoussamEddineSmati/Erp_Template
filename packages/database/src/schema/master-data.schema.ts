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
import { accounts, taxRates } from './accounting.schema';

export const itemTypeEnum = pgEnum('item_type', ['STOCK', 'SERVICE']);

export const partnerTypeEnum = pgEnum('partner_type', [
  'CUSTOMER',
  'SUPPLIER',
  'BOTH',
]);

export const priceListTypeEnum = pgEnum('price_list_type', [
  'SALES',
  'PURCHASE',
]);

export const unitsOfMeasure = pgTable(
  'units_of_measure',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 120 }).notNull(),
    nameAr: varchar('name_ar', { length: 120 }).notNull(),
    isBase: boolean('is_base').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('uq_uom_company_code').on(t.companyId, t.code)],
);

export const uomConversions = pgTable(
  'uom_conversions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    fromUomId: uuid('from_uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    toUomId: uuid('to_uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    conversionFactor: numeric('conversion_factor', {
      precision: 19,
      scale: 6,
    }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_uom_conv_pair').on(t.companyId, t.fromUomId, t.toUomId),
    check('chk_uom_conv_positive', sql`${t.conversionFactor} > 0`),
  ],
);

export const itemCategories = pgTable(
  'item_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    parentId: uuid('parent_id').references(
      (): AnyPgColumn => itemCategories.id,
      { onDelete: 'restrict' },
    ),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    inventoryAccountId: uuid('inventory_account_id').references(
      (): AnyPgColumn => accounts.id,
      { onDelete: 'restrict' },
    ),
    cogsAccountId: uuid('cogs_account_id').references(
      (): AnyPgColumn => accounts.id,
      { onDelete: 'restrict' },
    ),
    revenueAccountId: uuid('revenue_account_id').references(
      (): AnyPgColumn => accounts.id,
      { onDelete: 'restrict' },
    ),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_item_categories_company_code').on(t.companyId, t.code),
  ],
);

export const items = pgTable(
  'items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    sku: varchar('sku', { length: 64 }).notNull(),
    barcode: varchar('barcode', { length: 64 }),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    descriptionEn: text('description_en'),
    descriptionAr: text('description_ar'),
    categoryId: uuid('category_id').references(() => itemCategories.id, {
      onDelete: 'restrict',
    }),
    baseUomId: uuid('base_uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    itemType: itemTypeEnum('item_type').notNull().default('STOCK'),
    standardCost: numeric('standard_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    salePrice: numeric('sale_price', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    defaultTaxId: uuid('default_tax_id').references(
      (): AnyPgColumn => taxRates.id,
      { onDelete: 'restrict' },
    ),
    allowNegativeStock: boolean('allow_negative_stock')
      .notNull()
      .default(false),
    customData: jsonb('custom_data')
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
  },
  (t) => [
    uniqueIndex('uq_items_company_sku').on(t.companyId, t.sku),
    index('idx_items_category').on(t.companyId, t.categoryId),
  ],
);

export const partners = pgTable(
  'partners',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id').references(() => branches.id, {
      onDelete: 'restrict',
    }),
    code: varchar('code', { length: 64 }).notNull(),
    partnerType: partnerTypeEnum('partner_type').notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    taxNumber: varchar('tax_number', { length: 64 }),
    email: varchar('email', { length: 160 }),
    phone: varchar('phone', { length: 64 }),
    addressEn: text('address_en'),
    addressAr: text('address_ar'),
    arAccountId: uuid('ar_account_id').references(
      (): AnyPgColumn => accounts.id,
      { onDelete: 'restrict' },
    ),
    apAccountId: uuid('ap_account_id').references(
      (): AnyPgColumn => accounts.id,
      { onDelete: 'restrict' },
    ),
    creditLimit: numeric('credit_limit', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    paymentTermsDays: integer('payment_terms_days').notNull().default(30),
    customData: jsonb('custom_data')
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
  },
  (t) => [
    uniqueIndex('uq_partners_company_code').on(t.companyId, t.code),
    index('idx_partners_type').on(t.companyId, t.partnerType),
  ],
);

export const priceLists = pgTable(
  'price_lists',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 32 }).notNull(),
    nameEn: varchar('name_en', { length: 200 }).notNull(),
    nameAr: varchar('name_ar', { length: 200 }).notNull(),
    currencyCode: varchar('currency_code', { length: 3 })
      .notNull()
      .default('SAR'),
    priceListType: priceListTypeEnum('price_list_type')
      .notNull()
      .default('SALES'),
    isDefault: boolean('is_default').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex('uq_price_lists_company_code').on(t.companyId, t.code)],
);

export const priceListItems = pgTable(
  'price_list_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    priceListId: uuid('price_list_id')
      .notNull()
      .references(() => priceLists.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    uomId: uuid('uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    minQty: numeric('min_qty', { precision: 19, scale: 6 })
      .notNull()
      .default('1.000000'),
    unitPrice: numeric('unit_price', { precision: 19, scale: 4 }).notNull(),
    validFrom: date('valid_from'),
    validTo: date('valid_to'),
  },
  (t) => [
    uniqueIndex('uq_price_list_item_tier').on(
      t.priceListId,
      t.itemId,
      t.uomId,
      t.minQty,
    ),
    check(
      'chk_price_list_item_non_neg',
      sql`${t.minQty} > 0 AND ${t.unitPrice} >= 0`,
    ),
  ],
);
