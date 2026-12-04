/**
 * Wire types for the Treasury, Accounting and Platform Admin pages.
 * Mirrors the API response shapes (defined locally, no server package imports).
 * All monetary values are decimal strings (never floats).
 */

export interface PagedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export type BankCashType = 'BANK' | 'CASH';

export interface BankCashAccount {
  id: string;
  companyId: string;
  branchId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: BankCashType;
  glAccountId: string;
  currencyCode: string;
  bankName: string | null;
  iban: string | null;
  isActive: boolean;
}

export type PaymentType = 'RECEIPT' | 'PAYMENT';
export type PaymentMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'CARD';
export type PaymentTargetType = 'SALES_INVOICE' | 'SUPPLIER_BILL';
export type PaymentStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'POSTED'
  | 'REVERSED';

export interface PaymentAllocation {
  id?: string;
  targetType: PaymentTargetType;
  targetId: string;
  allocatedAmount: string;
}

export interface PaymentEntry {
  id: string;
  docNumber: string;
  paymentType: PaymentType;
  partnerId: string;
  bankCashAccountId: string;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  referenceNo: string | null;
  currencyCode: string;
  exchangeRate: string;
  amount: string;
  baseAmount: string;
  status: PaymentStatus;
  journalEntryId: string | null;
  memo: string | null;
  allocations?: PaymentAllocation[];
}

export interface PartnerOption {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  partnerType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
}

export interface OpenDocument {
  id: string;
  docNumber: string;
  docType: string;
  status: string;
  grandTotal: string;
  paidAmount: string;
  /** Amount settled by credit/debit notes (absent on older payloads = 0). */
  creditedAmount?: string | null;
  currencyCode?: string;
  docDate?: string;
}

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
export type NormalBalance = 'DEBIT' | 'CREDIT';

export interface LedgerAccount {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: AccountType;
  subType: string | null;
  parentId: string | null;
  isGroup: boolean;
  requiresPartner: boolean;
  normalBalance: NormalBalance;
  currencyCode: string | null;
  isActive: boolean;
}

export interface LedgerAccountNode extends LedgerAccount {
  children: LedgerAccountNode[];
}

export interface FlatAccountRow {
  account: LedgerAccount;
  depth: number;
  hasChildren: boolean;
}

export type JournalStatus = 'POSTED' | 'REVERSED';

export interface JournalEntryLine {
  id: string;
  lineNo: number;
  accountId: string;
  partnerId: string | null;
  costCenterCode: string | null;
  description: string | null;
  currencyCode: string;
  exchangeRate: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
}

export interface JournalEntry {
  id: string;
  entryNumber: string;
  postingDate: string;
  sourceModule: string;
  sourceDocType: string;
  sourceDocNumber: string;
  memo: string | null;
  status: JournalStatus;
  totalDebit: string;
  totalCredit: string;
  reversedByEntryId: string | null;
  reversalOfEntryId: string | null;
  lines?: JournalEntryLine[];
}

export interface JournalLineDraft {
  key: string;
  accountId: string;
  partnerId: string;
  description: string;
  debit: string;
  credit: string;
}

export interface TrialBalanceRow {
  accountId: string;
  code: string;
  nameEn: string;
  nameAr: string;
  accountType: string;
  normalBalance: NormalBalance;
  isGroup: boolean;
  debit: string;
  credit: string;
  netBalance: string;
}

export interface TrialBalanceReport {
  from: string | null;
  to: string | null;
  branchId: string | null;
  totalDebit: string;
  totalCredit: string;
  rows: TrialBalanceRow[];
}

export interface GeneralLedgerEntry {
  journalEntryId: string;
  entryNumber: string;
  postingDate: string;
  sourceModule: string;
  sourceDocType: string;
  sourceDocNumber: string;
  memo: string | null;
  status: string;
  lineNo: number;
  description: string | null;
  currencyCode: string;
  debit: string;
  credit: string;
  baseDebit: string;
  baseCredit: string;
  runningBalance: string;
}

export interface GeneralLedgerReport {
  account: LedgerAccount;
  from: string | null;
  to: string | null;
  openingBalance: string;
  totalDebit: string;
  totalCredit: string;
  periodDebit: string;
  periodCredit: string;
  closingBalance: string;
  entries: GeneralLedgerEntry[];
}

export interface PlatformUser {
  id: string;
  email: string;
  fullNameEn: string;
  fullNameAr: string;
  preferredLocale: 'en' | 'ar';
  isActive: boolean;
  defaultBranchId: string | null;
  lastLoginAt: string | null;
}

export type DataScopeValue = 'ALL' | 'COMPANY' | 'BRANCH' | 'OWN';

export interface PlatformRole {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  dataScope?: DataScopeValue;
  isSystem: boolean;
}

export interface PlatformPermission {
  id: string;
  code: string;
  module: string;
  resource: string;
  action: string;
  descriptionEn: string;
  descriptionAr: string;
}

export interface WorkflowStep {
  id: string;
  stepOrder: number;
  roleId: string;
  actionLabelEn: string;
  actionLabelAr: string;
  requireComment: boolean;
}

export interface WorkflowDefinition {
  id: string;
  docType: string;
  nameEn: string;
  nameAr: string;
  minAmount: string;
  isActive: boolean;
  steps: WorkflowStep[];
}

export interface AuditLogRow {
  id: string;
  actorUserId: string | null;
  entityType: string;
  entityId: string;
  action: string;
  beforeData: Record<string, unknown> | null;
  afterData: Record<string, unknown> | null;
  correlationId: string | null;
  ipAddress: string | null;
  createdAt: string;
}

export type CustomFieldKind = 'TEXT' | 'NUMBER' | 'DECIMAL' | 'DATE' | 'BOOLEAN' | 'SELECT';

export interface CustomFieldDefinitionRow {
  id: string;
  entityType: string;
  fieldKey: string;
  fieldType: CustomFieldKind;
  labelEn: string;
  labelAr: string;
  isRequired: boolean;
  validationRules: Record<string, unknown>;
  sortOrder: number;
  isActive: boolean;
}

export interface DocumentSequenceRow {
  id: string;
  branchId: string;
  docType: string;
  fiscalYear: number;
  prefix: string;
  nextNumber: number;
  padding: number;
}

export interface BranchOption {
  id: string;
  code?: string;
  nameEn: string;
  nameAr: string;
}
