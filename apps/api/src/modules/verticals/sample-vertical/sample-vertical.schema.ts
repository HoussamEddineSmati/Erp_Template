import {
  branches,
  check,
  companies,
  date,
  index,
  integer,
  items,
  journalEntries,
  jsonb,
  numeric,
  partners,
  pgTable,
  sql,
  text,
  timestamp,
  uniqueIndex,
  unitsOfMeasure,
  users,
  uuid,
  varchar,
  warehouses,
} from '@erp/database';

export const vSampleJobOrders = pgTable(
  'v_sample_job_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'restrict' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'restrict' }),
    docNumber: varchar('doc_number', { length: 64 }).notNull(),
    partnerId: uuid('partner_id')
      .notNull()
      .references(() => partners.id, { onDelete: 'restrict' }),
    warehouseId: uuid('warehouse_id').references(() => warehouses.id, {
      onDelete: 'restrict',
    }),
    titleEn: varchar('title_en', { length: 200 }).notNull(),
    titleAr: varchar('title_ar', { length: 200 }).notNull(),
    scheduledDate: date('scheduled_date').notNull(),
    completionDate: date('completion_date'),
    status: varchar('status', { length: 32 }).notNull().default('DRAFT'),
    currentWorkflowStep: integer('current_workflow_step').notNull().default(0),
    laborFee: numeric('labor_fee', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    partsCost: numeric('parts_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    totalCost: numeric('total_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    journalEntryId: uuid('journal_entry_id').references(
      () => journalEntries.id,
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
    uniqueIndex('uq_v_sample_job_orders_company_no').on(
      t.companyId,
      t.docNumber,
    ),
    index('idx_v_sample_job_orders_company_branch').on(
      t.companyId,
      t.branchId,
    ),
    check(
      'chk_v_sample_job_orders_non_negative',
      sql`${t.laborFee} >= 0 AND ${t.partsCost} >= 0 AND ${t.totalCost} >= 0`,
    ),
  ],
);

export const vSampleJobParts = pgTable(
  'v_sample_job_parts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    jobOrderId: uuid('job_order_id')
      .notNull()
      .references(() => vSampleJobOrders.id, { onDelete: 'cascade' }),
    lineNo: integer('line_no').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id, { onDelete: 'restrict' }),
    uomId: uuid('uom_id')
      .notNull()
      .references(() => unitsOfMeasure.id, { onDelete: 'restrict' }),
    qty: numeric('qty', { precision: 19, scale: 6 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
    totalCost: numeric('total_cost', { precision: 19, scale: 4 })
      .notNull()
      .default('0.0000'),
  },
  (t) => [
    uniqueIndex('uq_v_sample_job_parts_line').on(t.jobOrderId, t.lineNo),
    index('idx_v_sample_job_parts_job').on(t.jobOrderId),
    check('chk_v_sample_job_parts_qty_positive', sql`${t.qty} > 0`),
  ],
);
