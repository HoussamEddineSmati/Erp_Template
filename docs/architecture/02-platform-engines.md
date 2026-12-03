# 02 — Platform Core Engines (`modules/core/*`)

## 1. Core Layer Boundary

The `apps/api/src/modules/core/` directory contains **9 foundational platform engines** that power every domain and vertical module.

**Strict Architectural Rule:** `modules/core/*` depends ONLY on `@erp/shared`, `@erp/database`, and sibling `core` primitives. It **NEVER** imports from `modules/domains/*` or `modules/verticals/*`. Domain-specific side effects (such as posting a sales invoice to GL or adjusting stock on delivery) attach through `WorkflowService.registerHook(docType, hook)` or invoke `core` services directly inside a database transaction (`tx`).

---

## 2. Engine-by-Engine Specification

### 2.1 Identity & Access Management (`modules/core/iam`)

| Aspect | Specification |
|---|---|
| **Tables** | `users`, `roles`, `permissions`, `role_permissions`, `user_roles`, `refresh_tokens` |
| **Authentication** | Self-hosted JWT access tokens (`15m`) + opaque refresh token rotation (`7d`, SHA-256 hashed in `refresh_tokens`, `replaced_by_token_id` chain) + `bcryptjs` password hashing |
| **Authorization** | `module:resource:action` permission codes (`@erp/shared/permissions`) + `DataScope` (`ALL \| COMPANY \| BRANCH \| OWN`) |
| **Guards** | `JwtAuthGuard`, `PermissionsGuard` (`@RequirePermissions(...)`), `ScopeGuard` |
| **Failure Modes** | Expired/revoked refresh token triggers family revocation (`401 Unauthorized`); missing permission returns `403 Forbidden`; branch switch to unauthorized branch returns `403 Forbidden` |

---

### 2.2 Organization & Fiscal Calendar (`modules/core/org`)

| Aspect | Specification |
|---|---|
| **Tables** | `companies`, `branches`, `fiscal_years`, `fiscal_periods` |
| **Capabilities** | Multi-company configuration (`base_currency_code`, `allow_negative_stock`), branch management (`is_headquarters`), fiscal year creation with automatic 12-period monthly generation, period status lifecycle (`OPEN \| CLOSED \| LOCKED`) |
| **Key Contract** | `OrgService.resolveOpenFiscalPeriod(tx, companyId, postingDate)` — returns the active `OPEN` period covering `postingDate`, or throws `ClosedFiscalPeriodError` (`422`) |
| **Failure Modes** | Overlapping or invalid date ranges (`end_date < start_date`) rejected at DTO and DB `CHECK` level; posting into `CLOSED` or `LOCKED` periods blocked before ledger insertion |

---

### 2.3 Gapless Fiscal Sequences (`modules/core/sequences`)

| Aspect | Specification |
|---|---|
| **Tables** | `document_sequences` |
| **Format** | `{PREFIX}-{BRANCH_CODE}-{YYYY}-{SEQ:5}` (e.g., `SINV-RYD-2026-00001`, `JE-JED-2026-00042`) |
| **Contract** | `SequenceService.nextValue(tx, { companyId, branchId, docType, date }) -> Promise<{ formattedNumber, fiscalYear, seqNumber }>` |
| **Concurrency** | Executes `SELECT ... FROM document_sequences WHERE company_id = $1 AND branch_id = $2 AND doc_type = $3 AND fiscal_year = $4 FOR UPDATE` inside the caller's ACID transaction `tx`. If the transaction rolls back (e.g., validation failure), the sequence increment rolls back atomically—guaranteeing **zero gaps** on posted fiscal documents. |
| **Failure Modes** | Concurrent requests serialize cleanly on the row lock; missing sequence auto-initializes or throws `MissingSequenceConfigurationError` depending on strictness policy |

---

### 2.4 Workflow & Approval Engine (`modules/core/workflow`)

| Aspect | Specification |
|---|---|
| **Tables** | `workflow_definitions`, `workflow_steps` |
| **Lifecycle** | Enforces `@erp/shared/document-lifecycle` transitions: `DRAFT -> PENDING_APPROVAL \| APPROVED`, `PENDING_APPROVAL -> APPROVED \| DRAFT`, `APPROVED -> POSTED`, `POSTED -> REVERSED`, `REVERSED -> []` |
| **Contract** | `WorkflowService.transition(tx, { companyId, branchId, docType, docId, currentStatus, action, actorUserId, actorRoleIds, amount?, comment? })` |
| **Hook Registry** | `WorkflowService.registerHook(docType, { onBeforeTransition?, onAfterPost?, onAfterReverse? })` |
| **Approval Rules** | Evaluates active `workflow_definitions` matching `(companyId, docType)` where `amount >= min_amount`. Multi-step sequential approvals verify `actorRoleIds` includes `step.roleId` and enforce `require_comment` when configured. |
| **Failure Modes** | Invalid state jump (e.g. `DRAFT -> POSTED` or mutating `REVERSED`) throws `InvalidDocumentTransitionError` (`409 Conflict`); unauthorized approver role throws `403 Forbidden` |

---

### 2.5 Immutable Audit Trail (`modules/core/audit`)

| Aspect | Specification |
|---|---|
| **Tables** | `audit_logs` (append-only; no update or delete endpoints) |
| **Contract** | `AuditService.log(tx, { companyId, branchId?, actorUserId?, entityType, entityId, action, beforeData?, afterData?, correlationId?, ipAddress? })` |
| **Atomicity** | Always accepts `tx` (`DbExecutor`) so audit entries commit or roll back atomically with the business mutation they record. |
| **Querying** | Read-only `AuditController` filtered by `(companyId, entityType, entityId)` and date range, respecting `DataScope`. |

---

### 2.6 Custom Fields Engine (`modules/core/custom-fields`)

| Aspect | Specification |
|---|---|
| **Tables** | `custom_field_definitions` + `custom_data JSONB` on extensible tables (`partners`, `items`, `sales_documents`, `purchase_documents`, `payment_entries`, `journal_entries`) |
| **Field Types** | `TEXT`, `NUMBER`, `DECIMAL`, `DATE`, `BOOLEAN`, `SELECT` |
| **Contract** | `CustomFieldsService.validateCustomData(companyId, entityType, customData)` |
| **Behavior** | Loads active definitions for `(companyId, entityType)`, enforces `is_required`, validates field types and `validation_rules` (e.g., min/max, regex, `options` list for `SELECT`), and strips or rejects unknown keys per policy before persistence. |

---

### 2.7 Attachments & Object Storage (`modules/core/attachments`)

| Aspect | Specification |
|---|---|
| **Tables** | `attachments` |
| **Abstraction** | `StorageProvider` interface (`putObject`, `getObjectStream`, `deleteObject`) with two self-hosted implementations: `LocalFsStorageProvider` (`STORAGE_DRIVER=local`) and `S3MinioStorageProvider` (`STORAGE_DRIVER=s3` via `@aws-sdk/client-s3` pointing to MinIO). |
| **Security** | Validates MIME allowlist and max file size; scopes metadata queries by `company_id` and `entity_type`/`entity_id`; zero third-party cloud storage dependencies. |

---

### 2.8 Notifications Engine (`modules/core/notifications`)

| Aspect | Specification |
|---|---|
| **Tables** | `notifications` |
| **Capabilities** | Bilingual (`title_en`/`title_ar`, `body_en`/`body_ar`) in-app notification feed with read/unread tracking (`is_read`, `read_at`) plus optional self-hosted SMTP relay (`SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`) for workflow approval alerts. |
| **Contract** | `NotificationsService.notifyUser(txOrDb, payload)` |

---

### 2.9 Bilingual Printing Engine (`modules/core/printing`)

| Aspect | Specification |
|---|---|
| **Dependencies** | `@erp/shared/i18n`, `@erp/shared/einvoice-qr`, `qrcode` |
| **Capabilities** | Renders print-ready HTML/CSS templates in English (`dir="ltr"`) and Arabic (`dir="rtl"`) for Tax Invoices, Credit Notes, Orders, and Journal Vouchers. Embeds ZATCA-compliant UTF-8 TLV Base64 QR SVGs/data-URIs generated from posted document data (`sellerName`, `vatNumber`, `timestampIso`, `totalWithVat`, `vatTotal`). |
| **Frontend Synergy** | Matches `apps/web` `InvoicePrintTemplate` so browser print-to-PDF and backend HTML export produce consistent legal documents. |
