# 04 — Database ERD & Schema Reference (`@erp/database`)

## 1. Purpose & Design Principles

`@erp/database` defines the canonical PostgreSQL 16 relational model using **Drizzle ORM (`drizzle-orm@^0.45.4`)** across **7 modular schema files and 40 normalized tables**:

1. **Multi-Company & Multi-Branch Tenant Isolation:** Every operational table includes `company_id` (`UUID` FK -> `companies.id`, `ON DELETE RESTRICT`), and branch-scoped operational tables (`warehouses`, `document_sequences`, `sales_documents`, `purchase_documents`, `bank_cash_accounts`, `payment_entries`, `journal_entries`, `stock_ledger_entries`) carry `branch_id` (`UUID` FK -> `branches.id`, `ON DELETE RESTRICT`).
2. **Strict Financial & Quantity Precision Contract:**
   - **All Monetary Columns:** `NUMERIC(19, 4)` (TypeScript `string` via Drizzle default `mode: 'string'`). Zero `FLOAT`, `REAL`, or `DOUBLE PRECISION` columns exist anywhere in the schema.
   - **All Quantities, UoM Factors, FX Rates & Tax Rates:** `NUMERIC(19, 6)`.
3. **Bilingual EN/AR Data Model:** Master records, CoA accounts, tax rates, currencies, roles, custom field labels, and notifications store explicit `name_en` / `name_ar` (or `label_en` / `label_ar`, `title_en` / `title_ar`) columns.
4. **60/40 `custom_data JSONB` Extensibility:** Extensible entities (`partners`, `items`, `sales_documents`, `purchase_documents`, `payment_entries`, `journal_entries`) expose `custom_data JSONB NOT NULL DEFAULT '{}'::jsonb` validated at runtime against `custom_field_definitions`.
5. **Immutable Append-Only Ledgers:** `journal_entries`, `journal_entry_lines`, `stock_ledger_entries`, and `audit_logs` are append-only systems of record. Three layers enforce it: (a) DB `CHECK` constraints, (b) `ON DELETE RESTRICT` foreign keys (including `journal_entry_lines.journal_entry_id`) plus the partial unique indexes `uq_journal_entries_reversal_of` / `uq_stock_ledger_reversal_of_entry` (one contra per original), and (c) **BEFORE UPDATE/DELETE/TRUNCATE triggers installed by `packages/database/src/harden.sql`** (`pnpm --filter @erp/database db:harden`). `db:push` does **not** create triggers, so `db:harden` must be run after every `db:push` (it is idempotent; `db:seed` does not depend on it). The only UPDATE the triggers permit is `journal_entries` POSTED -> REVERSED with `reversed_by_entry_id` pointing at the contra entry (`reversal_of_entry_id = id`); every other column must stay unchanged.

---

## 2. Global Cross-Schema ERD

```mermaid
erDiagram
    companies ||--o{ branches : "has branches"
    companies ||--o{ fiscal_years : "owns"
    fiscal_years ||--o{ fiscal_periods : "contains"
    companies ||--o{ users : "employs"
    companies ||--o{ roles : "defines"
    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "assigned to"
    users ||--o{ user_roles : "holds"
    roles ||--o{ user_roles : "assigned"
    companies ||--o{ document_sequences : "numbers"
    companies ||--o{ workflow_definitions : "configures"
    workflow_definitions ||--o{ workflow_steps : "orders"
    companies ||--o{ accounts : "Chart of Accounts"
    currencies ||--o{ exchange_rates : "FX rates"
    accounts ||--o{ tax_rates : "VAT accounts"
    companies ||--o{ items : "catalog"
    companies ||--o{ partners : "customers & suppliers"
    branches ||--o{ warehouses : "operates"
    warehouses ||--o{ stock_balances : "tracks"
    warehouses ||--o{ stock_ledger_entries : "records"
    partners ||--o{ sales_documents : "O2C"
    partners ||--o{ purchase_documents : "P2P"
    partners ||--o{ payment_entries : "Treasury"
    fiscal_periods ||--o{ journal_entries : "GL period"
    journal_entries ||--o{ journal_entry_lines : "double-entry lines"
```

---

## 3. Per-Schema Table Reference (7 Files / 40 Tables)

### 3.1 Organization & Fiscal Calendar (`src/schema/org.schema.ts` — 4 Tables)

**Enums:** `fiscal_period_status` (`OPEN`, `CLOSED`, `LOCKED`)

```mermaid
erDiagram
    companies ||--o{ branches : "company_id"
    companies ||--o{ fiscal_years : "company_id"
    fiscal_years ||--o{ fiscal_periods : "fiscal_year_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `companies` | `id uuid` | `code varchar(32)`, `name_en varchar(200)`, `name_ar varchar(200)`, `tax_number varchar(64)`, `commercial_reg_no varchar(64)`, `base_currency_code varchar(3)` (`'SAR'`), `allow_negative_stock boolean`, `settings jsonb`, `is_active boolean` | `UNIQUE(code)` |
| `branches` | `id uuid` | `company_id uuid` FK->`companies.id`, `code varchar(32)`, `name_en/ar varchar(200)`, `is_headquarters boolean`, `is_active boolean` | `uq_branches_company_code (company_id, code)`, `idx_branches_company` |
| `fiscal_years` | `id uuid` | `company_id uuid` FK->`companies.id`, `code varchar(32)`, `name_en/ar varchar(200)`, `start_date date`, `end_date date`, `is_closed boolean` | `uq_fiscal_years_company_code (company_id, code)`, `chk_fiscal_years_dates (end_date >= start_date)` |
| `fiscal_periods` | `id uuid` | `company_id uuid`, `fiscal_year_id uuid` FK->`fiscal_years.id` (cascade), `period_number int`, `code varchar(32)`, `name_en/ar`, `start_date date`, `end_date date`, `status fiscal_period_status` | `uq_fiscal_periods_fy_num`, `uq_fiscal_periods_company_code`, `idx_fiscal_periods_company_dates`, `chk_fiscal_periods_dates` |

---

### 3.2 Identity & Access Management (`src/schema/iam.schema.ts` — 6 Tables)

**Enums:** `locale_code` (`en`, `ar`), `data_scope` (`ALL`, `COMPANY`, `BRANCH`, `OWN`)

```mermaid
erDiagram
    users ||--o{ user_roles : "user_id"
    roles ||--o{ user_roles : "role_id"
    roles ||--o{ role_permissions : "role_id"
    permissions ||--o{ role_permissions : "permission_id"
    users ||--o{ refresh_tokens : "user_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `users` | `id uuid` | `company_id uuid`, `default_branch_id uuid` FK->`branches.id` (set null), `email varchar(160)`, `password_hash varchar(255)`, `full_name_en/ar varchar(200)`, `preferred_locale locale_code`, `is_active boolean`, `last_login_at timestamptz` | `UNIQUE(email)`, `idx_users_company (company_id)` |
| `roles` | `id uuid` | `company_id uuid`, `code varchar(64)`, `name_en/ar varchar(200)`, `data_scope data_scope`, `is_system boolean` | `uq_roles_company_code (company_id, code)` |
| `permissions` | `id uuid` | `code varchar(128)`, `module varchar(64)`, `resource varchar(64)`, `action varchar(64)`, `description_en/ar varchar(255)` | `UNIQUE(code)`, `idx_permissions_module (module, resource)` |
| `role_permissions` | `(role_id, permission_id)` | `role_id uuid` FK->`roles.id` (cascade), `permission_id uuid` FK->`permissions.id` (cascade) | `pk_role_permissions (role_id, permission_id)` |
| `user_roles` | `id uuid` | `user_id uuid`, `role_id uuid`, `company_id uuid`, `branch_id uuid` (nullable) | `uq_user_roles_assignment UNIQUE NULLS NOT DISTINCT (user_id, role_id, company_id, branch_id)`, `idx_user_roles_user` |
| `refresh_tokens` | `id uuid` | `user_id uuid`, `token_hash varchar(128)`, `expires_at timestamptz`, `revoked_at timestamptz`, `replaced_by_token_id uuid` (self-FK), `user_agent`, `ip_address` | `UNIQUE(token_hash)`, `idx_refresh_tokens_user (user_id, expires_at)` |

---

### 3.3 Platform Engines (`src/schema/platform.schema.ts` — 7 Tables)

**Enums:** `custom_field_type` (`TEXT`, `NUMBER`, `DECIMAL`, `DATE`, `BOOLEAN`, `SELECT`), `storage_driver` (`LOCAL`, `S3`)

```mermaid
erDiagram
    workflow_definitions ||--o{ workflow_steps : "workflow_definition_id"
    roles ||--o{ workflow_steps : "role_id"
    companies ||--o{ document_sequences : "company_id"
    companies ||--o{ audit_logs : "company_id"
    companies ||--o{ custom_field_definitions : "company_id"
    companies ||--o{ attachments : "company_id"
    users ||--o{ notifications : "user_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `document_sequences` | `id uuid` | `company_id`, `branch_id`, `doc_type varchar(64)`, `fiscal_year int`, `prefix varchar(32)`, `next_number int`, `padding int` | `uq_doc_sequences_key (company_id, branch_id, doc_type, fiscal_year)`, `chk_doc_sequences_positive (next_number >= 1 AND padding >= 1)` (**`FOR UPDATE` lock target**) |
| `workflow_definitions` | `id uuid` | `company_id`, `doc_type varchar(64)`, `name_en/ar`, **`min_amount numeric(19,4)`**, `is_active boolean` | `idx_workflow_defs_lookup (company_id, doc_type, is_active)` |
| `workflow_steps` | `id uuid` | `workflow_definition_id uuid` FK (cascade), `step_order int`, `role_id uuid` FK->`roles.id`, `action_label_en/ar varchar(160)`, `require_comment boolean` | `uq_workflow_steps_order (workflow_definition_id, step_order)` |
| `audit_logs` | `id uuid` | `company_id`, `branch_id`, `actor_user_id`, `entity_type varchar(64)`, `entity_id uuid`, `action varchar(64)`, `before_data jsonb`, `after_data jsonb`, `correlation_id`, `ip_address`, `created_at timestamptz` | `idx_audit_logs_entity`, `idx_audit_logs_created` (**Append-only**: trigger `trg_audit_logs_append_only`) |
| `custom_field_definitions` | `id uuid` | `company_id`, `entity_type varchar(64)`, `field_key varchar(64)`, `field_type custom_field_type`, `label_en/ar`, `is_required boolean`, `validation_rules jsonb`, `sort_order int`, `is_active boolean` | `uq_custom_fields_key (company_id, entity_type, field_key)` |
| `attachments` | `id uuid` | `company_id`, `branch_id`, `entity_type`, `entity_id`, `file_name`, `mime_type`, `size_bytes int`, `storage_driver storage_driver`, `storage_key text`, `uploaded_by_user_id uuid` | `idx_attachments_entity (company_id, entity_type, entity_id)` |
| `notifications` | `id uuid` | `company_id`, `user_id uuid` FK (cascade), `title_en/ar`, `body_en/ar text`, `entity_type`, `entity_id`, `is_read boolean`, `read_at timestamptz` | `idx_notifications_user_unread (user_id, is_read, created_at)` |

---

### 3.4 Accounting & Tax (`src/schema/accounting.schema.ts` — 6 Tables)

**Enums:** `account_type` (`ASSET`, `LIABILITY`, `EQUITY`, `REVENUE`, `EXPENSE`), `normal_balance` (`DEBIT`, `CREDIT`), `journal_status` (`POSTED`, `REVERSED`)

```mermaid
erDiagram
    currencies ||--o{ exchange_rates : "from/to currency"
    accounts ||--o{ accounts : "parent_id"
    accounts ||--o{ tax_rates : "output/input account"
    fiscal_periods ||--o{ journal_entries : "fiscal_period_id"
    journal_entries ||--o{ journal_entry_lines : "journal_entry_id"
    accounts ||--o{ journal_entry_lines : "account_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `currencies` | `code varchar(3)` | `name_en/ar varchar(120)`, `symbol varchar(16)`, `decimal_places int`, `is_active boolean` | Natural PK `code` |
| `exchange_rates` | `id uuid` | `company_id`, `from_currency varchar(3)`, `to_currency varchar(3)`, **`rate numeric(19,6)`**, `effective_date date` | `uq_exchange_rates_date`, `chk_exchange_rates_positive (rate > 0)` |
| `accounts` | `id uuid` | `company_id`, `code varchar(32)`, `name_en/ar`, `account_type`, `sub_type`, `parent_id` (self-FK), `is_group`, `requires_partner`, `normal_balance`, `currency_code`, `is_system`, `is_active` | `uq_accounts_company_code (company_id, code)`, `idx_accounts_parent` |
| `tax_rates` | `id uuid` | `company_id`, `code varchar(32)`, `name_en/ar`, **`rate numeric(19,6)`**, `output_account_id uuid`, `input_account_id uuid`, `is_default`, `is_active` | `uq_tax_rates_company_code`, `chk_tax_rates_non_negative (rate >= 0)` |
| `journal_entries` | `id uuid` | `company_id`, `branch_id`, `fiscal_period_id`, `entry_number`, `posting_date date`, `source_module`, `source_doc_type`, `source_doc_id uuid`, `source_doc_number`, `status journal_status`, `reversed_by_entry_id`, `reversal_of_entry_id`, **`total_debit numeric(19,4)`**, **`total_credit numeric(19,4)`**, `custom_data jsonb`, `posted_by_user_id`, `posted_at` | `uq_journal_entries_company_no`, `idx_journal_entries_posting_date`, `uq_journal_entries_reversal_of` (partial unique on `reversal_of_entry_id` WHERE NOT NULL), `idx_journal_entries_source`, `chk_journal_entries_balanced (total_debit = total_credit AND total_debit >= 0)` (**Append-only**: trigger `trg_journal_entries_guard`) |
| `journal_entry_lines` | `id uuid` | `journal_entry_id` FK->`journal_entries.id` (**restrict**), `line_no int`, `account_id`, `partner_id` FK->`partners.id`, `cost_center_code`, `currency_code`, **`exchange_rate numeric(19,6)`**, **`debit numeric(19,4)`**, **`credit numeric(19,4)`**, **`base_debit numeric(19,4)`**, **`base_credit numeric(19,4)`** | `uq_journal_lines_entry_line`, `idx_journal_lines_account`, `idx_journal_lines_partner`, `chk_journal_lines_doc_amounts`, `chk_journal_lines_base_amounts` (**Append-only**: trigger `trg_journal_entry_lines_append_only`) |

---

### 3.5 Master Data (`src/schema/master-data.schema.ts` — 7 Tables)

**Enums:** `item_type` (`STOCK`, `SERVICE`), `partner_type` (`CUSTOMER`, `SUPPLIER`, `BOTH`), `price_list_type` (`SALES`, `PURCHASE`)

```mermaid
erDiagram
    units_of_measure ||--o{ uom_conversions : "from/to uom"
    item_categories ||--o{ items : "category_id"
    units_of_measure ||--o{ items : "base_uom_id"
    price_lists ||--o{ price_list_items : "price_list_id"
    items ||--o{ price_list_items : "item_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `units_of_measure` | `id uuid` | `company_id`, `code varchar(32)`, `name_en/ar varchar(120)`, `is_base boolean`, `is_active boolean` | `uq_uom_company_code (company_id, code)` |
| `uom_conversions` | `id uuid` | `company_id`, `from_uom_id`, `to_uom_id`, **`conversion_factor numeric(19,6)`**, `is_active boolean` | `uq_uom_conv_pair`, `chk_uom_conv_positive (conversion_factor > 0)` |
| `item_categories` | `id uuid` | `company_id`, `parent_id` (self-FK), `code`, `name_en/ar`, `inventory_account_id`, `cogs_account_id`, `revenue_account_id`, `is_active` | `uq_item_categories_company_code` |
| `items` | `id uuid` | `company_id`, `sku varchar(64)`, `barcode`, `name_en/ar`, `category_id`, `base_uom_id`, `item_type`, **`standard_cost numeric(19,4)`**, **`sale_price numeric(19,4)`**, `default_tax_id`, `allow_negative_stock`, `custom_data jsonb`, `is_active` | `uq_items_company_sku (company_id, sku)`, `idx_items_category` |
| `partners` | `id uuid` | `company_id`, `branch_id`, `code varchar(64)`, `partner_type`, `name_en/ar`, `tax_number`, `email`, `phone`, `ar_account_id`, `ap_account_id`, **`credit_limit numeric(19,4)`**, `payment_terms_days int`, `custom_data jsonb`, `is_active` | `uq_partners_company_code (company_id, code)`, `idx_partners_type` |
| `price_lists` | `id uuid` | `company_id`, `code varchar(32)`, `name_en/ar`, `currency_code varchar(3)`, `price_list_type`, `is_default`, `is_active` | `uq_price_lists_company_code` |
| `price_list_items` | `id uuid` | `price_list_id` FK (cascade), `item_id`, `uom_id`, **`min_qty numeric(19,6)`**, **`unit_price numeric(19,4)`**, `valid_from date`, `valid_to date` | `uq_price_list_item_tier`, `chk_price_list_item_non_neg (min_qty > 0 AND unit_price >= 0)` |

---

### 3.6 Inventory & Warehousing (`src/schema/inventory.schema.ts` — 3 Tables)

```mermaid
erDiagram
    branches ||--o{ warehouses : "branch_id"
    warehouses ||--o{ stock_balances : "warehouse_id"
    items ||--o{ stock_balances : "item_id"
    warehouses ||--o{ stock_ledger_entries : "warehouse_id"
    items ||--o{ stock_ledger_entries : "item_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `warehouses` | `id uuid` | `company_id`, `branch_id`, `code varchar(32)`, `name_en/ar`, `is_default boolean`, `is_active boolean` | `uq_warehouses_company_code`, `idx_warehouses_branch` |
| `stock_balances` | `id uuid` | `company_id`, `warehouse_id`, `item_id`, **`qty_on_hand numeric(19,6)`**, **`avg_unit_cost numeric(19,4)`**, **`total_value numeric(19,4)`**, `updated_at timestamptz` | `uq_stock_balances_wh_item (company_id, warehouse_id, item_id)` (**`FOR UPDATE` lock target**) |
| `stock_ledger_entries` | `id uuid` | `company_id`, `branch_id`, `warehouse_id`, `item_id`, `voucher_type`, `voucher_id uuid`, `voucher_number`, `posting_date date`, **`qty_delta numeric(19,6)`**, **`unit_cost numeric(19,4)`**, **`total_cost numeric(19,4)`**, **`balance_qty numeric(19,6)`**, **`balance_value numeric(19,4)`**, `is_reversal boolean`, `reversal_of_entry_id` (self-FK), `created_by_user_id` | `idx_stock_ledger_wh_item_date`, `idx_stock_ledger_voucher`, `uq_stock_ledger_reversal_of_entry` (partial unique on `reversal_of_entry_id` WHERE NOT NULL) (**Append-only**: trigger `trg_stock_ledger_entries_append_only`) |

---

### 3.7 Commercial O2C, P2P & Treasury (`src/schema/commercial.schema.ts` — 7 Tables)

**Enums:** `document_status` (`DRAFT`, `PENDING_APPROVAL`, `APPROVED`, `POSTED`, `REVERSED`), `sales_doc_type` (`QUOTATION`, `ORDER`, `DELIVERY`, `INVOICE`, `CREDIT_NOTE`), `purchase_doc_type` (`ORDER`, `RECEIPT`, `BILL`, `DEBIT_NOTE`), `bank_cash_type` (`BANK`, `CASH`), `payment_type` (`RECEIPT`, `PAYMENT`), `payment_method` (`CASH`, `BANK_TRANSFER`, `CHEQUE`, `CARD`), `payment_target_type` (`SALES_INVOICE`, `SUPPLIER_BILL`)

```mermaid
erDiagram
    sales_documents ||--o{ sales_document_lines : "document_id"
    purchase_documents ||--o{ purchase_document_lines : "document_id"
    bank_cash_accounts ||--o{ payment_entries : "bank_cash_account_id"
    payment_entries ||--o{ payment_allocations : "payment_entry_id"
```

| Table | Primary Key | Key Columns & Types | Constraints & Indexes |
|---|---|---|---|
| `sales_documents` | `id uuid` | `company_id`, `branch_id`, `doc_type sales_doc_type`, `doc_number`, `source_document_id` (self-FK), `partner_id`, `warehouse_id`, `doc_date`, `due_date`, `status document_status`, `current_workflow_step int`, `currency_code`, **`exchange_rate numeric(19,6)`**, **`subtotal/discount_amount/tax_total/grand_total/paid_amount numeric(19,4)`**, `qr_payload text`, `journal_entry_id`, `reversed_by_document_id`, `custom_data jsonb` | `uq_sales_docs_company_no`, `idx_sales_docs_partner`, `idx_sales_docs_branch_status` |
| `sales_document_lines` | `id uuid` | `document_id` FK (cascade), `line_no int`, `item_id`, `uom_id`, `description`, **`qty numeric(19,6)`**, **`base_qty numeric(19,6)`**, **`unit_price numeric(19,4)`**, **`discount_amount numeric(19,4)`**, `tax_id`, **`tax_rate numeric(19,6)`**, **`tax_amount numeric(19,4)`**, **`line_total numeric(19,4)`** | `uq_sales_lines_doc_line`, `chk_sales_lines_positive (qty > 0 AND base_qty > 0 AND unit_price >= 0)` |
| `purchase_documents` | `id uuid` | `company_id`, `branch_id`, `doc_type purchase_doc_type`, `doc_number`, `supplier_invoice_no`, `source_document_id` (self-FK), `partner_id`, `warehouse_id`, `doc_date`, `due_date`, `status`, `current_workflow_step`, `currency_code`, **`exchange_rate numeric(19,6)`**, **`subtotal/discount_amount/tax_total/grand_total/paid_amount numeric(19,4)`**, `journal_entry_id`, `reversed_by_document_id`, `custom_data jsonb` | `uq_purchase_docs_company_no`, `idx_purchase_docs_partner`, `idx_purchase_docs_branch_status` |
| `purchase_document_lines` | `id uuid` | `document_id` FK (cascade), `line_no int`, `item_id`, `uom_id`, `description`, **`qty numeric(19,6)`**, **`base_qty numeric(19,6)`**, **`unit_price numeric(19,4)`**, **`discount_amount numeric(19,4)`**, `tax_id`, **`tax_rate numeric(19,6)`**, **`tax_amount numeric(19,4)`**, **`line_total numeric(19,4)`** | `uq_purchase_lines_doc_line`, `chk_purchase_lines_positive (qty > 0 AND base_qty > 0 AND unit_price >= 0)` |
| `bank_cash_accounts` | `id uuid` | `company_id`, `branch_id`, `code`, `name_en/ar`, `account_type bank_cash_type`, `gl_account_id`, `currency_code`, `bank_name`, `iban`, `is_active` | `uq_bank_cash_company_code` |
| `payment_entries` | `id uuid` | `company_id`, `branch_id`, `doc_number`, `payment_type`, `partner_id`, `bank_cash_account_id`, `payment_date`, `payment_method`, `reference_no`, `currency_code`, **`exchange_rate numeric(19,6)`**, **`amount numeric(19,4)`**, **`base_amount numeric(19,4)`**, `status`, `current_workflow_step`, `journal_entry_id`, `reversed_by_payment_id`, `custom_data jsonb` | `uq_payments_company_no`, `idx_payments_partner` |
| `payment_allocations` | `id uuid` | `payment_entry_id` FK (cascade), `target_type payment_target_type`, `target_id uuid`, **`allocated_amount numeric(19,4)`** | `uq_payment_alloc_target`, `idx_payment_alloc_target_lookup`, `chk_payment_alloc_positive (allocated_amount > 0)` |

---

## 4. Concurrency, Locking & Integrity Guarantees

1. **`SELECT ... FOR UPDATE` Serialization:**
   - `document_sequences` row lock prevents concurrent number collisions and guarantees gapless sequences upon rollback.
   - `stock_balances` row lock sorted by `(warehouse_id, item_id)` prevents lost stock updates, race-condition negative balances, and MWA cost corruption.
2. **Database `CHECK` Constraints:**
   - `journal_entries`: `total_debit = total_credit AND total_debit >= 0`
   - `journal_entry_lines`: non-negative and mutually exclusive `debit`/`credit` and `base_debit`/`base_credit`
   - `sales_document_lines` & `purchase_document_lines`: `qty > 0 AND base_qty > 0 AND unit_price >= 0`
   - `payment_allocations`: `allocated_amount > 0`
   - `exchange_rates` & `uom_conversions`: strictly `> 0`
3. **Foreign Key Deletion Policy:** Tenant, master-data, account, partner, item, branch and ledger FKs (including `journal_entry_lines.journal_entry_id`, `journal_entries.reversed_by_entry_id` / `reversal_of_entry_id`, `stock_ledger_entries.reversal_of_entry_id`, and the `journal_entry_id` link on sales/purchase documents and payments) use `ON DELETE RESTRICT`, so referenced accounts, partners, items, branches and posted vouchers cannot be orphaned or destroyed. Pure child/detail rows of a *mutable* parent still `CASCADE` from it (document lines, payment allocations, workflow steps, role-permission links, price-list items, fiscal periods of a fiscal year, notifications): they carry no ledger weight.
4. **Ledger Triggers (`harden.sql`):** `erp_forbid_ledger_mutation()` rejects UPDATE/DELETE/TRUNCATE on `journal_entry_lines`, `stock_ledger_entries` and `audit_logs`; `erp_guard_journal_entries()` rejects DELETE/TRUNCATE on `journal_entries` and every UPDATE except the reversal transition described above. A DBA repairing data must `ALTER TABLE ... DISABLE TRIGGER` in a change-controlled transaction and re-enable it afterwards (there is deliberately no application-level bypass).

---

## 5. Migrations & Deterministic Seeding Workflow

- **Generate SQL Migrations (offline-capable):**
  ```bash
  pnpm --filter @erp/database db:generate
  # Emits SQL into packages/database/migrations/0000_*.sql (40 CREATE TABLE statements)
  ```
- **Push / Apply Schema to PostgreSQL 16:**
  ```bash
  pnpm db:push
  # or: pnpm db:migrate
  ```
- **Install Ledger Triggers (after every `db:push` / `db:migrate`):**
  ```bash
  pnpm --filter @erp/database db:harden
  # applies packages/database/src/harden.sql (CREATE OR REPLACE FUNCTION + DROP/CREATE TRIGGER; idempotent)
  ```
- **Idempotent Seed (`src/seed.ts`):**
  ```bash
  pnpm db:seed
  ```
  Uses deterministic RFC-4122-valid UUIDs (`seedUuid`) inside `withTransaction` with `.onConflictDoNothing()` to seed `SAR`/`USD`/`EUR`, `ALNOOR` company (`RYD` + `JED` branches), `FY2026` (12 `OPEN` periods), 28-account IFRS/SME EN/AR CoA, `VAT15` & `VAT0`, 7 roles with `DataScope`, 3 demo users (`admin@erp.local`, `finance@erp.local`, `jeddah@erp.local`), warehouses, UoMs + conversions, sample items/categories/partners/price-list, bank/cash accounts, sequences across both branches, and workflow definitions.
