import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  date,
  index,
  numeric,
  pgTable,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { branches, companies } from './org.schema';
import { users } from './iam.schema';
import { items } from './master-data.schema';

export const warehouses = pgTable(
  'warehouses',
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
    uniqueIndex('uq_warehouses_company_code').on(t.companyId, t.code),
    index('idx_warehouses_branch').on(t.companyId, t.branchId),
  ],
);

export const stockBalances = pgTable(
  'stock_balances',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    qtyOnHand: numeric('qty_on_hand', { precision: 19, scale: 6 })
      .notNull()
      .default('0.000000'),
    avgUnitCost: numeric('avg_unit_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    totalValue: numeric('total_value', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_stock_balances_wh_item').on(
      t.companyId,
      t.warehouseId,
      t.itemId,
    ),
  ],
);

export const stockLedgerEntries = pgTable(
  'stock_ledger_entries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id')
      .notNull()
      .references(() => warehouses.id, { onDelete: 'restrict' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    voucherType: varchar('voucher_type', { length: 64 }).notNull(),
    voucherId: uuid('voucher_id').notNull(),
    voucherNumber: varchar('voucher_number', { length: 64 }).notNull(),
    postingDate: date('posting_date').notNull(),
    qtyDelta: numeric('qty_delta', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 4 }).notNull(),
    totalCost: numeric('total_cost', { precision: 19, scale: 4 }).notNull(),
    balanceQty: numeric('balance_qty', { precision: 19, scale: 6 }).notNull(),
    balanceValue: numeric('balance_value', {
      precision: 19,
      scale: 4,
    }).notNull(),
    isReversal: boolean('is_reversal').notNull().default(false),
    reversalOfEntryId: uuid('reversal_of_entry_id').references(
      (): AnyPgColumn => stockLedgerEntries.id,
      { onDelete: 'restrict' },
    ),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('idx_stock_ledger_wh_item_date').on(
      t.companyId,
      t.warehouseId,
      t.itemId,
      t.postingDate,
    ),
    index('idx_stock_ledger_voucher').on(
      t.companyId,
      t.voucherType,
      t.voucherId,
    ),
    uniqueIndex('uq_stock_ledger_reversal_of_entry')
      .on(t.reversalOfEntryId)
      .where(sql`${t.reversalOfEntryId} IS NOT NULL`),
  ],
);
