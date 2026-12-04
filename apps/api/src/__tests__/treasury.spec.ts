import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpStatus,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { HTTP_CODE_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  accounts,
  bankCashAccounts,
  branches,
  companies,
  currencies,
  customFieldDefinitions,
  journalEntries,
  journalEntryLines,
  partners,
  paymentAllocations,
  paymentEntries,
  purchaseDocuments,
  salesDocuments,
  workflowDefinitions,
  workflowSteps,
} from '@erp/database';
import { CORE_PERMISSIONS, roundMoney, toDecimal } from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import type { AuditService } from '../modules/core/audit/audit.service';
import { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import { WorkflowService } from '../modules/core/workflow/workflow.service';
import type { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';
import type { MasterDataService } from '../modules/domains/master-data/master-data.service';
import { TreasuryController } from '../modules/domains/treasury/treasury.controller';
import {
  type ListBankCashAccountsQueryDto,
  createBankCashAccountBodySchema,
  createPaymentEntryBodySchema,
  listBankCashAccountsQuerySchema,
  postPaymentEntrySchema,
  reversePaymentEntrySchema,
  updatePaymentEntrySchema,
  workflowCommentBodySchema,
} from '../modules/domains/treasury/treasury.dto';
import { TreasuryService } from '../modules/domains/treasury/treasury.service';

interface ColumnPredicate {
  column: string;
  op: 'eq' | 'ne' | 'in' | 'gte' | 'lte';
  value: unknown;
}

function extractSqlTextAndParams(queryObj: unknown): {
  text: string;
  params: unknown[];
} {
  const params: unknown[] = [];
  const chunks: string[] = [];

  function walk(node: unknown) {
    if (node === null || node === undefined) return;
    if (
      typeof node === 'string' ||
      typeof node === 'number' ||
      typeof node === 'boolean'
    ) {
      params.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === 'object') {
      const rec = node as { value?: unknown; queryChunks?: unknown[] };
      if (Array.isArray(rec.queryChunks)) {
        for (const c of rec.queryChunks) walk(c);
        return;
      }
      if (Array.isArray(rec.value)) {
        chunks.push((rec.value as string[]).join(''));
        return;
      }
    }
    params.push(node);
  }

  walk(queryObj);
  return { text: chunks.join(' '), params };
}

function extractPredicates(node: unknown): ColumnPredicate[] {
  const predicates: ColumnPredicate[] = [];

  function walk(n: unknown): void {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const item of n) walk(item);
      return;
    }
    const rec = n as { queryChunks?: unknown[] };
    if (!Array.isArray(rec.queryChunks)) return;

    const chunks = rec.queryChunks;
    // Detect binary/in Drizzle SQL expressions: [StringChunk, Column, StringChunk(' = ' | ' <> ' | ' in ' | ' >= ' | ' <= '), Param | Array<Param>, ...]
    let colName: string | null = null;
    let op: ColumnPredicate['op'] | null = null;
    let val: unknown;
    let hasVal = false;
    let isNestedCompound = false;

    for (const c of chunks) {
      if (c && typeof c === 'object' && 'queryChunks' in c) {
        isNestedCompound = true;
      }
    }

    if (isNestedCompound) {
      for (const c of chunks) walk(c);
      return;
    }

    for (const c of chunks) {
      if (!c || typeof c !== 'object') continue;
      if ('name' in c && typeof (c as { name: unknown }).name === 'string' && 'table' in c) {
        colName = (c as { name: string }).name;
      } else if ('value' in c && Array.isArray((c as { value: unknown }).value) && !('encoder' in c)) {
        const txt = ((c as { value: string[] }).value).join('');
        if (txt.includes('<>')) op = 'ne';
        else if (txt.includes('>=')) op = 'gte';
        else if (txt.includes('<=')) op = 'lte';
        else if (txt.toLowerCase().includes(' in ')) op = 'in';
        else if (txt.includes('=')) op = 'eq';
      } else if ('encoder' in c && 'value' in c) {
        val = (c as { value: unknown }).value;
        hasVal = true;
      }
    }

    if (colName && op && hasVal) {
      predicates.push({ column: colName, op, value: val });
    } else if (colName && op === 'in') {
      // Handle inArray where values are wrapped in an array of Param nodes
      const arrValues: unknown[] = [];
      for (const c of chunks) {
        if (Array.isArray(c)) {
          for (const item of c) {
            if (item && typeof item === 'object' && 'encoder' in item && 'value' in item) {
              arrValues.push((item as { value: unknown }).value);
            } else {
              arrValues.push(item);
            }
          }
        }
      }
      if (arrValues.length > 0) {
        predicates.push({ column: colName, op: 'in', value: arrValues });
      }
    }
  }

  walk(node);
  return predicates;
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function matchesPredicates(
  row: Record<string, unknown>,
  predicates: ColumnPredicate[],
): boolean {
  for (const pred of predicates) {
    const key = snakeToCamel(pred.column);
    const actual = row[key];
    switch (pred.op) {
      case 'eq':
        if (actual !== pred.value) return false;
        break;
      case 'ne':
        if (actual === pred.value) return false;
        break;
      case 'in': {
        const list = Array.isArray(pred.value) ? pred.value : [pred.value];
        if (!list.includes(actual)) return false;
        break;
      }
      case 'gte':
        if (String(actual ?? '') < String(pred.value ?? '')) return false;
        break;
      case 'lte':
        if (String(actual ?? '') > String(pred.value ?? '')) return false;
        break;
    }
  }
  return true;
}

function createTreasuryHarness(opts?: {
  withRequiredCustomField?: boolean;
  fiscalPeriodOpen?: boolean;
}) {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';

  const adminUserId = '44444444-4444-4444-8444-444444444441';
  const financeUserId = '44444444-4444-4444-8444-444444444442';
  const jeddahUserId = '44444444-4444-4444-8444-444444444443';
  const accountantUserId = '44444444-4444-4444-8444-444444444444';
  const ownUserId = '44444444-4444-4444-8444-444444444499';

  const roleAdminId = '55555555-5555-4555-8555-555555555551';
  const roleFinanceMgrId = '55555555-5555-4555-8555-555555555552';
  const roleSalesUserId = '55555555-5555-4555-8555-555555555553';

  const custId = '66666666-6666-4666-8666-666666666601';
  const suppId = '66666666-6666-4666-8666-666666666602';
  const bothPartnerId = '66666666-6666-4666-8666-666666666603';
  const inactivePartnerId = '66666666-6666-4666-8666-666666666604';

  const accGroupCashBankId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1110';
  const accCashId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1111';
  const accBankId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1112';
  const accArId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1120';
  const accApId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa2110';
  const accFxGainId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210';
  const accFxLossId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5220';
  const accInactiveAssetId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1199';

  const bankRydId = 'd1111111-1111-4111-8111-111111111111';
  const cashRydId = 'd2222222-2222-4222-8222-222222222222';
  const cashJedId = 'd3333333-3333-4333-8333-333333333333';

  const wfPaymentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0010';

  const companyRow = {
    id: companyId,
    code: 'ALNOOR',
    nameEn: 'Al-Noor Trading Co.',
    nameAr: 'شركة النور للتجارة',
    baseCurrencyCode: 'SAR',
    taxNumber: '300000000000003',
  };

  const branchRows = [
    {
      id: branchRydId,
      companyId,
      code: 'RYD',
      nameEn: 'Riyadh HQ',
      nameAr: 'الرياض',
      isHeadquarters: true,
      isActive: true,
    },
    {
      id: branchJedId,
      companyId,
      code: 'JED',
      nameEn: 'Jeddah Branch',
      nameAr: 'جدة',
      isHeadquarters: false,
      isActive: true,
    },
  ];

  const currencyRows = [
    { code: 'SAR', nameEn: 'Saudi Riyal', nameAr: 'ريال سعودي', decimalPlaces: 2, isActive: true },
    { code: 'USD', nameEn: 'US Dollar', nameAr: 'دولار أمريكي', decimalPlaces: 2, isActive: true },
    { code: 'EUR', nameEn: 'Euro', nameAr: 'يورو', decimalPlaces: 2, isActive: true },
    { code: 'XYZ', nameEn: 'Inactive Currency', nameAr: 'عملة غير نشطة', decimalPlaces: 2, isActive: false },
  ];

  const accountRows = [
    {
      id: accGroupCashBankId,
      companyId,
      code: '1110',
      nameEn: 'Cash & Bank (Group)',
      accountType: 'ASSET',
      subType: null,
      isGroup: true,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accCashId,
      companyId,
      code: '1111',
      nameEn: 'Cash on Hand',
      accountType: 'ASSET',
      subType: 'CASH',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accBankId,
      companyId,
      code: '1112',
      nameEn: 'Bank Account',
      accountType: 'ASSET',
      subType: 'BANK',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accArId,
      companyId,
      code: '1120',
      nameEn: 'Accounts Receivable',
      accountType: 'ASSET',
      subType: 'RECEIVABLE',
      isGroup: false,
      requiresPartner: true,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accApId,
      companyId,
      code: '2110',
      nameEn: 'Accounts Payable',
      accountType: 'LIABILITY',
      subType: 'PAYABLE',
      isGroup: false,
      requiresPartner: true,
      normalBalance: 'CREDIT',
      isActive: true,
    },
    {
      id: accFxGainId,
      companyId,
      code: '4210',
      nameEn: 'Foreign Exchange Gain',
      accountType: 'REVENUE',
      subType: 'FX_GAIN',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'CREDIT',
      isActive: true,
    },
    {
      id: accFxLossId,
      companyId,
      code: '5220',
      nameEn: 'FX Loss & Rounding',
      accountType: 'EXPENSE',
      subType: 'FX_LOSS',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accInactiveAssetId,
      companyId,
      code: '1199',
      nameEn: 'Inactive Bank GL',
      accountType: 'ASSET',
      subType: 'BANK',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: false,
    },
  ];

  const partnerRows = [
    {
      id: custId,
      companyId,
      branchId: branchRydId,
      code: 'CUST-001',
      partnerType: 'CUSTOMER',
      nameEn: 'Horizon Retail',
      nameAr: 'الأفق للتجزئة',
      arAccountId: accArId,
      apAccountId: null,
      isActive: true,
    },
    {
      id: suppId,
      companyId,
      branchId: branchRydId,
      code: 'SUPP-001',
      partnerType: 'SUPPLIER',
      nameEn: 'Gulf Tech Supplies',
      nameAr: 'تقنية الخليج',
      arAccountId: null,
      apAccountId: accApId,
      isActive: true,
    },
    {
      id: bothPartnerId,
      companyId,
      branchId: branchRydId,
      code: 'PART-001',
      partnerType: 'BOTH',
      nameEn: 'United Logistics',
      nameAr: 'المتحدة للوجستيات',
      arAccountId: accArId,
      apAccountId: accApId,
      isActive: true,
    },
    {
      id: inactivePartnerId,
      companyId,
      branchId: branchRydId,
      code: 'PART-INACT',
      partnerType: 'BOTH',
      nameEn: 'Inactive Partner',
      nameAr: 'شريك غير نشط',
      arAccountId: accArId,
      apAccountId: accApId,
      isActive: false,
    },
  ];

  const wfDefs = [
    {
      id: wfPaymentId,
      companyId,
      docType: 'PAYMENT_ENTRY',
      nameEn: 'High-Value Payment Approval',
      nameAr: 'اعتماد المدفوعات عالية القيمة',
      minAmount: '10000.0000',
      isActive: true,
    },
  ];

  const wfSteps = [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccc0010',
      workflowDefinitionId: wfPaymentId,
      stepOrder: 1,
      roleId: roleFinanceMgrId,
      actionLabelEn: 'Finance Manager Approval',
      actionLabelAr: 'اعتماد المدير المالي',
      requireComment: true,
    },
  ];

  const cfDefs: Array<Record<string, unknown>> = opts?.withRequiredCustomField
    ? [
        {
          id: 'cf-pay-1',
          companyId,
          entityType: 'payment_entry',
          fieldKey: 'payment_channel',
          fieldType: 'SELECT',
          labelEn: 'Payment Channel',
          labelAr: 'قناة الدفع',
          isRequired: true,
          validationRules: { options: ['WIRE', 'POS'] },
          sortOrder: 1,
          isActive: true,
        },
      ]
    : [];

  let bankAccounts: Array<Record<string, unknown>> = [
    {
      id: cashRydId,
      companyId,
      branchId: branchRydId,
      code: 'CASH-RYD',
      nameEn: 'Riyadh Main Cash',
      nameAr: 'صندوق الرياض',
      accountType: 'CASH',
      glAccountId: accCashId,
      currencyCode: 'SAR',
      bankName: null,
      iban: null,
      isActive: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    },
    {
      id: bankRydId,
      companyId,
      branchId: branchRydId,
      code: 'BANK-RYD',
      nameEn: 'Al-Rajhi Bank Riyadh',
      nameAr: 'مصرف الراجحي الرياض',
      accountType: 'BANK',
      glAccountId: accBankId,
      currencyCode: 'SAR',
      bankName: 'Al-Rajhi Bank',
      iban: 'SA0380000000608010167519',
      isActive: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    },
    {
      id: cashJedId,
      companyId,
      branchId: branchJedId,
      code: 'CASH-JED',
      nameEn: 'Jeddah Cash',
      nameAr: 'صندوق جدة',
      accountType: 'CASH',
      glAccountId: accCashId,
      currencyCode: 'SAR',
      bankName: null,
      iban: null,
      isActive: true,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    },
  ];

  let payments: Array<Record<string, unknown>> = [];
  let allocations: Array<Record<string, unknown>> = [];
  let salesDocs: Array<Record<string, unknown>> = [];
  let purchaseDocs: Array<Record<string, unknown>> = [];
  let jeEntries: Array<Record<string, unknown>> = [];
  let jeLines: Array<Record<string, unknown>> = [];
  let auditLogs: Array<Record<string, unknown>> = [];
  let seqCounters: Record<string, number> = {};
  const lockOrderLog: Array<{ table: string; id: string }> = [];
  const fiscalPeriodOpen = opts?.fiscalPeriodOpen ?? true;

  const seedSalesInvoice = (overrides?: Partial<Record<string, unknown>>) => {
    const id = (overrides?.id as string | undefined) ?? randomUUID();
    const row = {
      id,
      companyId,
      branchId: branchRydId,
      docType: 'INVOICE',
      docNumber: `SINV-RYD-2026-${String(salesDocs.length + 1).padStart(5, '0')}`,
      partnerId: custId,
      currencyCode: 'SAR',
      status: 'POSTED',
      grandTotal: '1150.0000',
      paidAmount: '0.0000',
      creditedAmount: '0.0000',
      exchangeRate: '1.000000',
      createdByUserId: adminUserId,
      updatedAt: new Date(),
      ...overrides,
    };
    salesDocs.push(row);
    return row;
  };

  const seedSupplierBill = (overrides?: Partial<Record<string, unknown>>) => {
    const id = (overrides?.id as string | undefined) ?? randomUUID();
    const row = {
      id,
      companyId,
      branchId: branchRydId,
      docType: 'BILL',
      docNumber: `BILL-RYD-2026-${String(purchaseDocs.length + 1).padStart(5, '0')}`,
      partnerId: suppId,
      currencyCode: 'SAR',
      status: 'POSTED',
      grandTotal: '1150.0000',
      paidAmount: '0.0000',
      creditedAmount: '0.0000',
      exchangeRate: '1.000000',
      createdByUserId: adminUserId,
      updatedAt: new Date(),
      ...overrides,
    };
    purchaseDocs.push(row);
    return row;
  };

  const exec = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlTextAndParams(sqlQuery);

      if (text.includes('FROM payment_entries') && text.includes('FOR UPDATE')) {
        const [pId, cId] = params as [string, string];
        const match = payments.find((p) => p.id === pId && p.companyId === cId);
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  doc_number: match.docNumber,
                  payment_type: match.paymentType,
                  partner_id: match.partnerId,
                  bank_cash_account_id: match.bankCashAccountId,
                  payment_date: match.paymentDate,
                  payment_method: match.paymentMethod,
                  reference_no: match.referenceNo ?? null,
                  currency_code: match.currencyCode,
                  exchange_rate: match.exchangeRate,
                  amount: match.amount,
                  base_amount: match.baseAmount,
                  status: match.status,
                  current_workflow_step: match.currentWorkflowStep ?? 0,
                  journal_entry_id: match.journalEntryId ?? null,
                  reversed_by_payment_id: match.reversedByPaymentId ?? null,
                  memo: match.memo ?? null,
                  custom_data: match.customData ?? {},
                  created_by_user_id: match.createdByUserId,
                  posted_by_user_id: match.postedByUserId ?? null,
                  posted_at: match.postedAt ?? null,
                  created_at: match.createdAt ?? new Date(),
                  updated_at: match.updatedAt ?? new Date(),
                },
              ]
            : [],
        };
      }

      if (text.includes('FROM sales_documents') && text.includes('FOR UPDATE')) {
        const [docId, cId] = params as [string, string];
        lockOrderLog.push({ table: 'SALES_INVOICE', id: docId });
        const match = salesDocs.find((d) => d.id === docId && d.companyId === cId);
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  doc_type: match.docType,
                  doc_number: match.docNumber,
                  partner_id: match.partnerId,
                  currency_code: match.currencyCode,
                  status: match.status,
                  grand_total: match.grandTotal,
                  paid_amount: match.paidAmount,
                  credited_amount: match.creditedAmount ?? '0.0000',
                  exchange_rate: match.exchangeRate ?? '1.000000',
                  created_by_user_id: match.createdByUserId,
                },
              ]
            : [],
        };
      }

      if (text.includes('FROM purchase_documents') && text.includes('FOR UPDATE')) {
        const [docId, cId] = params as [string, string];
        lockOrderLog.push({ table: 'SUPPLIER_BILL', id: docId });
        const match = purchaseDocs.find((d) => d.id === docId && d.companyId === cId);
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  doc_type: match.docType,
                  doc_number: match.docNumber,
                  partner_id: match.partnerId,
                  currency_code: match.currencyCode,
                  status: match.status,
                  grand_total: match.grandTotal,
                  paid_amount: match.paidAmount,
                  credited_amount: match.creditedAmount ?? '0.0000',
                  exchange_rate: match.exchangeRate ?? '1.000000',
                  created_by_user_id: match.createdByUserId,
                },
              ]
            : [],
        };
      }

      if (text.includes('FROM journal_entries') && text.includes('FOR UPDATE')) {
        const [entryId, cId] = params as [string, string];
        const match = jeEntries.find((e) => e.id === entryId && e.companyId === cId);
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  entry_number: match.entryNumber,
                  posting_date: match.postingDate,
                  source_module: match.sourceModule,
                  source_doc_type: match.sourceDocType,
                  source_doc_id: match.sourceDocId,
                  source_doc_number: match.sourceDocNumber,
                  status: match.status,
                  reversed_by_entry_id: match.reversedByEntryId ?? null,
                  reversal_of_entry_id: match.reversalOfEntryId ?? null,
                  total_debit: match.totalDebit,
                  total_credit: match.totalCredit,
                },
              ]
            : [],
        };
      }

      return { rows: [] };
    }),
    select: vi.fn((projection?: Record<string, unknown>) => ({
      from: vi.fn((table: unknown) => {
        const getTableRows = (): Array<Record<string, unknown>> => {
          if (table === companies) return [companyRow];
          if (table === branches) return branchRows;
          if (table === currencies) return currencyRows;
          if (table === accounts) return accountRows;
          if (table === partners) return partnerRows;
          if (table === customFieldDefinitions) return cfDefs;
          if (table === workflowDefinitions) return wfDefs;
          if (table === workflowSteps) return wfSteps;
          if (table === bankCashAccounts) return bankAccounts;
          if (table === paymentEntries) return payments;
          if (table === paymentAllocations) return allocations;
          if (table === salesDocuments) return salesDocs;
          if (table === purchaseDocuments) return purchaseDocs;
          if (table === journalEntries) return jeEntries;
          if (table === journalEntryLines) return jeLines;
          return [];
        };

        return {
          where: vi.fn((whereNode: unknown) => {
            const predicates = extractPredicates(whereNode);
            const matched = getTableRows().filter((row) =>
              matchesPredicates(row, predicates),
            );

            if (projection && 'count' in projection) {
              return Promise.resolve([{ count: matched.length }]);
            }

            const resultPromise = Promise.resolve(matched) as Promise<
              Array<Record<string, unknown>>
            > & {
              limit: (n: number) => Promise<Array<Record<string, unknown>>>;
              orderBy: (...args: unknown[]) => {
                limit: (n: number) => {
                  offset: (o: number) => Promise<Array<Record<string, unknown>>>;
                };
              } & Promise<Array<Record<string, unknown>>>;
            };

            const orderByFn = vi.fn(() => {
              const ordered = [...matched];
              const p = Promise.resolve(ordered) as Promise<
                Array<Record<string, unknown>>
              > & {
                limit: (n: number) => {
                  offset: (o: number) => Promise<Array<Record<string, unknown>>>;
                };
              };
              p.limit = vi.fn((n: number) => {
                const sliced = ordered.slice(0, n) as unknown as Promise<
                  Array<Record<string, unknown>>
                > & {
                  offset: (o: number) => Promise<Array<Record<string, unknown>>>;
                };
                sliced.offset = vi.fn(async (o: number) =>
                  ordered.slice(o, o + n),
                );
                return sliced;
              });
              return p;
            });

            resultPromise.limit = vi.fn(async (n: number) =>
              matched.slice(0, n),
            );
            resultPromise.orderBy = orderByFn as unknown as typeof resultPromise.orderBy;
            return resultPromise;
          }),
        };
      }),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((payload: unknown) => {
        const rowsToInsert = Array.isArray(payload) ? payload : [payload];
        const inserted: Array<Record<string, unknown>> = [];
        for (const r of rowsToInsert) {
          const rec = {
            id: randomUUID(),
            createdAt: new Date(),
            updatedAt: new Date(),
            ...(r as Record<string, unknown>),
          };
          inserted.push(rec);
          if (table === bankCashAccounts) bankAccounts.push(rec);
          else if (table === paymentEntries) payments.push(rec);
          else if (table === paymentAllocations) allocations.push(rec);
          else if (table === journalEntries) jeEntries.push(rec);
          else if (table === journalEntryLines) jeLines.push(rec);
        }
        return {
          returning: vi.fn(async () => inserted),
        };
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn((whereNode: unknown) => {
          const predicates = extractPredicates(whereNode);
          const updated: Array<Record<string, unknown>> = [];
          const targetArr =
            table === bankCashAccounts
              ? bankAccounts
              : table === paymentEntries
                ? payments
                : table === salesDocuments
                  ? salesDocs
                  : table === purchaseDocuments
                    ? purchaseDocs
                    : table === journalEntries
                      ? jeEntries
                      : [];
          for (const row of targetArr) {
            if (matchesPredicates(row, predicates)) {
              Object.assign(row, patch);
              updated.push(row);
            }
          }
          return {
            returning: vi.fn(async () => updated),
          };
        }),
      })),
    })),
    delete: vi.fn((table: unknown) => ({
      where: vi.fn(async (whereNode: unknown) => {
        const predicates = extractPredicates(whereNode);
        if (table === paymentAllocations) {
          allocations = allocations.filter(
            (a) => !matchesPredicates(a, predicates),
          );
        }
        return [];
      }),
    })),
  };

  const mockDb = {
    ...exec,
    transaction: vi.fn(
      async (cb: (tx: ErpTransaction) => Promise<unknown>) => {
        const snapBankAccounts = structuredClone(bankAccounts);
        const snapPayments = structuredClone(payments);
        const snapAllocations = structuredClone(allocations);
        const snapSalesDocs = structuredClone(salesDocs);
        const snapPurchaseDocs = structuredClone(purchaseDocs);
        const snapJeEntries = structuredClone(jeEntries);
        const snapJeLines = structuredClone(jeLines);
        const snapAuditLogs = structuredClone(auditLogs);
        const snapSeqCounters = { ...seqCounters };
        try {
          return await cb(exec as unknown as ErpTransaction);
        } catch (err) {
          bankAccounts = snapBankAccounts;
          payments = snapPayments;
          allocations = snapAllocations;
          salesDocs = snapSalesDocs;
          purchaseDocs = snapPurchaseDocs;
          jeEntries = snapJeEntries;
          jeLines = snapJeLines;
          auditLogs = snapAuditLogs;
          seqCounters = snapSeqCounters;
          throw err;
        }
      },
    ),
  } as unknown as ErpDatabase;

  const auditService = {
    log: vi.fn(async (_tx: unknown, entry: Record<string, unknown>) => {
      const row = { id: randomUUID(), ...entry };
      auditLogs.push(row);
      return row;
    }),
  } as unknown as AuditService;

  const orgService = {
    requireOpenFiscalPeriod: vi.fn(async () => {
      if (!fiscalPeriodOpen) {
        throw new UnprocessableEntityException('Fiscal period is CLOSED');
      }
      return { id: 'fp-2026-01', status: 'OPEN' };
    }),
  } as unknown as OrgService;

  const sequenceService = {
    ensureSequence: vi.fn(async () => undefined),
    ensureSequenceForDate: vi.fn(async () => undefined),
    nextValue: vi.fn(
      async (
        _tx: unknown,
        input: { companyId: string; branchId: string; docType: string; date: string },
      ) => {
        const branchCode = input.branchId === branchJedId ? 'JED' : 'RYD';
        const key = `${branchCode}:${input.docType}`;
        const nextNum = (seqCounters[key] ?? 0) + 1;
        seqCounters[key] = nextNum;
        return {
          formattedNumber: `${input.docType}-${branchCode}-2026-${String(nextNum).padStart(5, '0')}`,
          fiscalYear: 2026,
          seqNumber: nextNum,
        };
      },
    ),
  } as unknown as SequenceService;

  const customFieldsService = new CustomFieldsService(mockDb, auditService);
  const workflowService = new WorkflowService(mockDb, auditService);

  const masterDataService = {
    getPartnerOrThrow: vi.fn(
      async (_tx: unknown, cId: string, partnerId: string) => {
        const p = partnerRows.find(
          (r) => r.id === partnerId && r.companyId === cId,
        );
        if (!p) throw new NotFoundException('Partner not found');
        return p;
      },
    ),
  } as unknown as MasterDataService;

  const accountingConfigService = {
    resolveExchangeRate: vi.fn(
      async (_tx: unknown, _cId: string, from: string, to: string) => {
        if (from === to) return '1.000000';
        if (from === 'USD' && to === 'SAR') return '3.750000';
        if (from === 'EUR' && to === 'SAR') return '4.050000';
        throw new UnprocessableEntityException(
          `No exchange rate configured for ${from} -> ${to}`,
        );
      },
    ),
  } as unknown as AccountingConfigService;

  const postingEngineService = new PostingEngineService(
    mockDb,
    orgService,
    sequenceService,
    auditService,
    customFieldsService,
    accountingConfigService,
  );

  const treasuryService = new TreasuryService(
    mockDb,
    masterDataService,
    accountingConfigService,
    postingEngineService,
    orgService,
    sequenceService,
    workflowService,
    customFieldsService,
    auditService,
  );

  const adminCtx: RequestContextData = {
    userId: adminUserId,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [roleAdminId],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-admin',
  };

  const financeCtx: RequestContextData = {
    userId: financeUserId,
    email: 'finance@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [roleFinanceMgrId],
    roles: ['FINANCE_MANAGER'],
    permissions: ['treasury:*:*', 'accounting:*:*'],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-finance',
  };

  const accountantCtx: RequestContextData = {
    userId: accountantUserId,
    email: 'accountant@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ACCOUNTANT'],
    permissions: ['treasury:*:*'],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-accountant',
  };

  const jeddahCtx: RequestContextData = {
    userId: jeddahUserId,
    email: 'jeddah@erp.local',
    companyId,
    activeBranchId: branchJedId,
    branchId: branchJedId,
    allowedBranchIds: [branchJedId],
    roleIds: [roleSalesUserId],
    roles: ['SALES_USER'],
    permissions: ['treasury:account:read', 'treasury:payment:read', 'treasury:payment:create', 'treasury:payment:submit', 'treasury:payment:approve', 'treasury:payment:post'],
    effectiveScope: 'BRANCH',
    dataScope: 'BRANCH',
    locale: 'en',
    correlationId: 'corr-jeddah',
  };

  const ownCtx: RequestContextData = {
    userId: ownUserId,
    email: 'own@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: [branchRydId],
    roleIds: [],
    roles: ['CASHIER'],
    permissions: ['treasury:account:read', 'treasury:payment:read', 'treasury:payment:create'],
    effectiveScope: 'OWN',
    dataScope: 'OWN',
    locale: 'en',
    correlationId: 'corr-own',
  };

  return {
    ids: {
      companyId,
      branchRydId,
      branchJedId,
      custId,
      suppId,
      bothPartnerId,
      inactivePartnerId,
      accGroupCashBankId,
      accCashId,
      accBankId,
      accArId,
      accApId,
      accInactiveAssetId,
      bankRydId,
      cashRydId,
      cashJedId,
      adminUserId,
      financeUserId,
      jeddahUserId,
      ownUserId,
    },
    ctxs: {
      adminCtx,
      financeCtx,
      accountantCtx,
      jeddahCtx,
      ownCtx,
    },
    state: {
      get bankAccounts() {
        return bankAccounts;
      },
      get payments() {
        return payments;
      },
      get allocations() {
        return allocations;
      },
      get salesDocs() {
        return salesDocs;
      },
      get purchaseDocs() {
        return purchaseDocs;
      },
      get jeEntries() {
        return jeEntries;
      },
      get jeLines() {
        return jeLines;
      },
      get auditLogs() {
        return auditLogs;
      },
      lockOrderLog,
    },
    seedSalesInvoice,
    seedSupplierBill,
    treasuryService,
    sequenceService,
    accountingConfigService,
    postingEngineService,
  };
}

describe('M4.3 TreasuryModule (F21)', () => {
  it('provisions the (branch, PAY, fiscalYear) sequence via ensureSequence before nextValue, using the paymentDate year', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({ grandTotal: '1150.0000' });

    const created = await h.treasuryService.createPayment(h.ctxs.accountantCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2027-02-10',
      paymentMethod: 'BANK_TRANSFER',
      amount: '1150.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: inv.id as string,
          allocatedAmount: '1150.0000',
        },
      ],
    });
    expect(created.status).toBe('DRAFT');

    const ensure = vi.mocked(h.sequenceService.ensureSequence);
    const next = vi.mocked(h.sequenceService.nextValue);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith(
      expect.anything(),
      {
        companyId: h.ids.companyId,
        branchId: h.ids.branchRydId,
        docType: 'PAY',
        fiscalYear: 2027,
        prefix: 'PAY',
        padding: 5,
      },
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(
      next.mock.invocationCallOrder[0] as number,
    );
  });

  it('1. Bank/Cash accounts: creates valid account, rejects group/requiresPartner/non-ASSET/duplicate code, and enforces branch isolation', async () => {
    const h = createTreasuryHarness();

    const created = await h.treasuryService.createBankCashAccount(
      h.ctxs.financeCtx,
      {
        code: 'BANK-RYD-2',
        nameEn: 'SNB Riyadh',
        nameAr: 'البنك الأهلي الرياض',
        accountType: 'BANK',
        glAccountId: h.ids.accBankId,
        bankName: 'Saudi National Bank',
        iban: 'SA4420000001234567891234',
      },
    );
    expect(created.code).toBe('BANK-RYD-2');
    expect(created.currencyCode).toBe('SAR');
    expect(created.branchId).toBe(h.ids.branchRydId);

    const fetched = await h.treasuryService.getBankCashAccountById(
      h.ctxs.financeCtx,
      created.id,
    );
    expect(fetched.iban).toBe('SA4420000001234567891234');

    const updated = await h.treasuryService.updateBankCashAccount(
      h.ctxs.financeCtx,
      created.id,
      { nameEn: 'SNB Corporate Riyadh', isActive: false },
    );
    expect(updated.nameEn).toBe('SNB Corporate Riyadh');
    expect(updated.isActive).toBe(false);

    // Reject group GL account 1110 (422)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-GRP',
        nameEn: 'Bad Group',
        nameAr: 'مجموعة',
        accountType: 'BANK',
        glAccountId: h.ids.accGroupCashBankId,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Reject requiresPartner GL account 1120 (422)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-AR',
        nameEn: 'Bad AR',
        nameAr: 'ذمم',
        accountType: 'BANK',
        glAccountId: h.ids.accArId,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Reject non-ASSET GL account 2110 (422)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-AP',
        nameEn: 'Bad AP',
        nameAr: 'موردين',
        accountType: 'BANK',
        glAccountId: h.ids.accApId,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Reject inactive GL account (422)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-INACT',
        nameEn: 'Inactive GL',
        nameAr: 'غير نشط',
        accountType: 'BANK',
        glAccountId: h.ids.accInactiveAssetId,
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Reject inactive currency (422)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-CURR',
        nameEn: 'Bad Currency',
        nameAr: 'عملة',
        accountType: 'BANK',
        glAccountId: h.ids.accBankId,
        currencyCode: 'XYZ',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Reject unknown GL account (404)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'BAD-404',
        nameEn: 'Missing GL',
        nameAr: 'مفقود',
        accountType: 'BANK',
        glAccountId: randomUUID(),
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // Reject duplicate code (409)
    await expect(
      h.treasuryService.createBankCashAccount(h.ctxs.financeCtx, {
        code: 'CASH-RYD',
        nameEn: 'Duplicate Cash',
        nameAr: 'مكرر',
        accountType: 'CASH',
        glAccountId: h.ids.accCashId,
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Branch-scoped listing & access
    const jedList = await h.treasuryService.listBankCashAccounts(
      h.ctxs.jeddahCtx,
      { page: 1, pageSize: 20, includeInactive: false },
    );
    expect(jedList.items.every((a) => a.branchId === h.ids.branchJedId)).toBe(
      true,
    );
    await expect(
      h.treasuryService.getBankCashAccountById(
        h.ctxs.jeddahCtx,
        h.ids.bankRydId,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('2. RECEIPT payment lifecycle: PAY-RYD sequence, below-threshold auto-APPROVED, idempotent approve, GL Dr Bank / Cr AR, updates invoice paidAmount', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({ grandTotal: '1150.0000' });

    const created = await h.treasuryService.createPayment(
      h.ctxs.accountantCtx,
      {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-10',
        paymentMethod: 'BANK_TRANSFER',
        amount: '1150.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: inv.id as string,
            allocatedAmount: '1150.0000',
          },
        ],
      },
    );

    expect(created.docNumber).toBe('PAY-RYD-2026-00001');
    expect(created.docNumber).toMatch(/^PAY-/);
    expect(created.status).toBe('DRAFT');
    expect(created.baseAmount).toBe('1150.0000');

    const submitted = await h.treasuryService.submitPayment(
      h.ctxs.accountantCtx,
      created.id,
      {},
    );
    expect(submitted.status).toBe('APPROVED');
    expect(submitted.currentWorkflowStep).toBe(0);

    // Idempotent approve when already APPROVED (step 0)
    const approved = await h.treasuryService.approvePayment(
      h.ctxs.accountantCtx,
      created.id,
      {},
    );
    expect(approved.status).toBe('APPROVED');
    const idempAudit = h.state.auditLogs.find(
      (a) =>
        a.entityId === created.id &&
        a.action === 'APPROVE' &&
        (a.afterData as Record<string, unknown>)?.idempotent === true,
    );
    expect(idempAudit).toBeDefined();

    const posted = await h.treasuryService.postPayment(
      h.ctxs.accountantCtx,
      created.id,
      {},
    );
    expect(posted.status).toBe('POSTED');
    expect(posted.journalEntryId).toBeTruthy();

    expect(inv.paidAmount).toBe('1150.0000');

    const je = h.state.jeEntries.find((e) => e.id === posted.journalEntryId);
    expect(je?.sourceModule).toBe('treasury');
    expect(je?.sourceDocType).toBe('PAYMENT_ENTRY');
    expect(je?.totalDebit).toBe('1150.0000');
    expect(je?.totalCredit).toBe('1150.0000');

    const lines = h.state.jeLines.filter(
      (l) => l.journalEntryId === posted.journalEntryId,
    );
    expect(lines).toHaveLength(2);
    const bankLine = lines.find((l) => l.accountId === h.ids.accBankId);
    const arLine = lines.find((l) => l.accountId === h.ids.accArId);
    expect(bankLine?.debit).toBe('1150.0000');
    expect(bankLine?.credit).toBe('0.0000');
    expect(arLine?.debit).toBe('0.0000');
    expect(arLine?.credit).toBe('1150.0000');
    expect(arLine?.partnerId).toBe(h.ids.custId);
  });

  it('3. Partial receipts across two payments accumulate paidAmount and reject over-settlement', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({ grandTotal: '1150.0000' });

    const p1 = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.cashRydId,
      paymentDate: '2026-03-11',
      paymentMethod: 'CASH',
      amount: '500.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: inv.id as string,
          allocatedAmount: '500.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, p1.id, {});
    await h.treasuryService.postPayment(h.ctxs.financeCtx, p1.id, {});
    expect(inv.paidAmount).toBe('500.0000');

    const p2 = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-12',
      paymentMethod: 'BANK_TRANSFER',
      amount: '650.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: inv.id as string,
          allocatedAmount: '650.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, p2.id, {});
    await h.treasuryService.postPayment(h.ctxs.financeCtx, p2.id, {});
    expect(inv.paidAmount).toBe('1150.0000');

    // Attempt further allocation on fully paid invoice
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-13',
        paymentMethod: 'BANK_TRANSFER',
        amount: '10.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: inv.id as string,
            allocatedAmount: '1.0000',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      h.state.salesDocs.find((d) => d.id === inv.id)?.paidAmount,
    ).toBe('1150.0000');
  });

  it('4. PAYMENT lifecycle against multiple SUPPLIER_BILL targets posts Dr AP / Cr Bank and updates bills', async () => {
    const h = createTreasuryHarness();
    const bill1 = h.seedSupplierBill({ grandTotal: '1150.0000' });
    const bill2 = h.seedSupplierBill({ grandTotal: '1380.0000' });

    const pay = await h.treasuryService.createPayment(h.ctxs.accountantCtx, {
      paymentType: 'PAYMENT',
      partnerId: h.ids.suppId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-15',
      paymentMethod: 'BANK_TRANSFER',
      amount: '2530.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SUPPLIER_BILL',
          targetId: bill1.id as string,
          allocatedAmount: '1150.0000',
        },
        {
          targetType: 'SUPPLIER_BILL',
          targetId: bill2.id as string,
          allocatedAmount: '1380.0000',
        },
      ],
    });
    expect(pay.docNumber).toMatch(/^PAY-/);

    await h.treasuryService.submitPayment(h.ctxs.accountantCtx, pay.id, {});
    await h.treasuryService.approvePayment(h.ctxs.accountantCtx, pay.id, {});
    const posted = await h.treasuryService.postPayment(
      h.ctxs.accountantCtx,
      pay.id,
      {},
    );

    expect(posted.status).toBe('POSTED');
    expect(bill1.paidAmount).toBe('1150.0000');
    expect(bill2.paidAmount).toBe('1380.0000');

    const lines = h.state.jeLines.filter(
      (l) => l.journalEntryId === posted.journalEntryId,
    );
    const apLine = lines.find((l) => l.accountId === h.ids.accApId);
    const bankLine = lines.find((l) => l.accountId === h.ids.accBankId);
    expect(apLine?.debit).toBe('2530.0000');
    expect(apLine?.credit).toBe('0.0000');
    expect(apLine?.partnerId).toBe(h.ids.suppId);
    expect(bankLine?.debit).toBe('0.0000');
    expect(bankLine?.credit).toBe('2530.0000');
  });

  it('5. BOTH dual-role partner routes RECEIPT to AR (1120) and PAYMENT to AP (2110)', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({
      partnerId: h.ids.bothPartnerId,
      grandTotal: '500.0000',
    });
    const bill = h.seedSupplierBill({
      partnerId: h.ids.bothPartnerId,
      grandTotal: '300.0000',
    });

    const receipt = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.bothPartnerId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-16',
      paymentMethod: 'BANK_TRANSFER',
      amount: '500.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: inv.id as string,
          allocatedAmount: '500.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, receipt.id, {});
    const postedR = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      receipt.id,
      {},
    );

    const payment = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'PAYMENT',
      partnerId: h.ids.bothPartnerId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-16',
      paymentMethod: 'BANK_TRANSFER',
      amount: '300.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SUPPLIER_BILL',
          targetId: bill.id as string,
          allocatedAmount: '300.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, payment.id, {});
    const postedP = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      payment.id,
      {},
    );

    const rLines = h.state.jeLines.filter(
      (l) => l.journalEntryId === postedR.journalEntryId,
    );
    const pLines = h.state.jeLines.filter(
      (l) => l.journalEntryId === postedP.journalEntryId,
    );
    expect(rLines.some((l) => l.accountId === h.ids.accArId && l.credit === '500.0000')).toBe(true);
    expect(pLines.some((l) => l.accountId === h.ids.accApId && l.debit === '300.0000')).toBe(true);
  });

  it('6. Multi-currency USD payment on a USD bank account resolves omitted rate and uses decimal.js for explicit rate', async () => {
    const h = createTreasuryHarness();
    // R2 m5: the payment currency must equal the bank/cash account currency, so the multi-currency
    // flow now runs against a USD-denominated account (the SAR BANK-RYD account rejects USD).
    const usdBank = await h.treasuryService.createBankCashAccount(h.ctxs.adminCtx, {
      code: 'BANK-USD',
      nameEn: 'USD Bank',
      nameAr: 'بنك دولار',
      accountType: 'BANK',
      glAccountId: h.ids.accBankId,
      currencyCode: 'USD',
    });

    // Omitted exchangeRate -> resolves via AccountingConfigService (3.750000)
    const usdAuto = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: usdBank.id,
      paymentDate: '2026-03-18',
      paymentMethod: 'BANK_TRANSFER',
      currencyCode: 'USD',
      amount: '100.0000',
      customData: {},
      allocations: [],
    });
    expect(usdAuto.currencyCode).toBe('USD');
    expect(usdAuto.exchangeRate).toBe('3.750000');
    expect(usdAuto.baseAmount).toBe('375.0000');

    await h.treasuryService.submitPayment(h.ctxs.financeCtx, usdAuto.id, {});
    const postedAuto = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      usdAuto.id,
      {},
    );
    const jeAuto = h.state.jeEntries.find(
      (e) => e.id === postedAuto.journalEntryId,
    );
    expect(jeAuto?.totalDebit).toBe('375.0000');
    expect(jeAuto?.totalCredit).toBe('375.0000');

    // Explicit exchangeRate 3.751234 -> 100.0000 * 3.751234 = 375.1234
    const usdExplicit = await h.treasuryService.createPayment(
      h.ctxs.financeCtx,
      {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: usdBank.id,
        paymentDate: '2026-03-18',
        paymentMethod: 'BANK_TRANSFER',
        currencyCode: 'USD',
        exchangeRate: '3.751234',
        amount: '100.0000',
        customData: {},
        allocations: [],
      },
    );
    expect(usdExplicit.baseAmount).toBe('375.1234');
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, usdExplicit.id, {});
    const postedExplicit = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      usdExplicit.id,
      {},
    );
    const jeExplicit = h.state.jeEntries.find(
      (e) => e.id === postedExplicit.journalEntryId,
    );
    expect(jeExplicit?.totalDebit).toBe('375.1234');
    expect(jeExplicit?.totalCredit).toBe('375.1234');
  });

  it('7. High-value payment (>= 10000.0000) enforces FINANCE_MANAGER + comment, rejects blank comment, supports reject -> resubmit -> approve -> post with audit comments', async () => {
    const h = createTreasuryHarness();

    const highPay = await h.treasuryService.createPayment(h.ctxs.accountantCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-20',
      paymentMethod: 'BANK_TRANSFER',
      amount: '15000.0000',
      memo: 'Advance deposit',
      customData: {},
      allocations: [],
    });

    const submitted = await h.treasuryService.submitPayment(
      h.ctxs.accountantCtx,
      highPay.id,
      {},
    );
    expect(submitted.status).toBe('PENDING_APPROVAL');
    expect(submitted.currentWorkflowStep).toBe(1);

    // Unauthorized branch user in Jeddah cannot approve (403)
    await expect(
      h.treasuryService.approvePayment(h.ctxs.jeddahCtx, highPay.id, {
        comment: 'Trying anyway',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Accountant (not FINANCE_MANAGER) cannot approve (403)
    await expect(
      h.treasuryService.approvePayment(h.ctxs.accountantCtx, highPay.id, {
        comment: 'Self approve',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // FINANCE_MANAGER with blank comment fails requireComment (400)
    await expect(
      h.treasuryService.approvePayment(h.ctxs.financeCtx, highPay.id, {}),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Reject with comment -> DRAFT (step 0)
    const rejected = await h.treasuryService.rejectPayment(
      h.ctxs.financeCtx,
      highPay.id,
      { comment: 'Need wire confirmation' },
    );
    expect(rejected.status).toBe('DRAFT');
    expect(rejected.currentWorkflowStep).toBe(0);

    // Resubmit -> PENDING_APPROVAL -> approve with comment -> APPROVED -> POSTED
    const resubmitted = await h.treasuryService.submitPayment(
      h.ctxs.accountantCtx,
      highPay.id,
      {},
    );
    expect(resubmitted.status).toBe('PENDING_APPROVAL');

    const approved = await h.treasuryService.approvePayment(
      h.ctxs.financeCtx,
      highPay.id,
      { comment: 'Wire verified' },
    );
    expect(approved.status).toBe('APPROVED');

    const posted = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      highPay.id,
      {},
    );
    expect(posted.status).toBe('POSTED');

    const rejectAudit = h.state.auditLogs.find(
      (a) => a.entityId === highPay.id && a.action === 'REJECT',
    );
    const approveAudit = h.state.auditLogs.find(
      (a) => a.entityId === highPay.id && a.action === 'APPROVE',
    );
    expect((rejectAudit?.afterData as Record<string, unknown>)?.comment).toBe(
      'Need wire confirmation',
    );
    expect((approveAudit?.afterData as Record<string, unknown>)?.comment).toBe(
      'Wire verified',
    );
  });

  it('8. Allocation boundary rejections, concurrent FOR UPDATE over-allocation guard, and deterministic lock ordering', async () => {
    const h = createTreasuryHarness();
    const invA = h.seedSalesInvoice({
      id: '90000000-0000-4000-8000-000000000001',
      grandTotal: '1150.0000',
    });
    const invB = h.seedSalesInvoice({
      id: '90000000-0000-4000-8000-000000000002',
      grandTotal: '500.0000',
    });
    const draftInv = h.seedSalesInvoice({
      status: 'DRAFT',
      grandTotal: '500.0000',
    });
    const usdInv = h.seedSalesInvoice({
      currencyCode: 'USD',
      grandTotal: '500.0000',
    });
    const otherCustInv = h.seedSalesInvoice({
      partnerId: h.ids.bothPartnerId,
      grandTotal: '500.0000',
    });
    const bill = h.seedSupplierBill({ grandTotal: '500.0000' });

    // DTO schema rejects sum(allocations) > amount, duplicate targets, zero/negative amounts
    const pipe = new ZodValidationPipe(createPaymentEntryBodySchema);
    expect(() =>
      pipe.transform(
        {
          paymentType: 'RECEIPT',
          partnerId: h.ids.custId,
          bankCashAccountId: h.ids.bankRydId,
          paymentDate: '2026-03-21',
          amount: '100.0000',
          allocations: [
            {
              targetType: 'SALES_INVOICE',
              targetId: invA.id,
              allocatedAmount: '150.0000',
            },
          ],
        },
        { type: 'body' },
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      pipe.transform(
        {
          paymentType: 'RECEIPT',
          partnerId: h.ids.custId,
          bankCashAccountId: h.ids.bankRydId,
          paymentDate: '2026-03-21',
          amount: '200.0000',
          allocations: [
            {
              targetType: 'SALES_INVOICE',
              targetId: invA.id,
              allocatedAmount: '50.0000',
            },
            {
              targetType: 'SALES_INVOICE',
              targetId: invA.id,
              allocatedAmount: '50.0000',
            },
          ],
        },
        { type: 'body' },
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      pipe.transform(
        {
          paymentType: 'RECEIPT',
          partnerId: h.ids.custId,
          bankCashAccountId: h.ids.bankRydId,
          paymentDate: '2026-03-21',
          amount: '0.0000',
        },
        { type: 'body' },
      ),
    ).toThrow(BadRequestException);

    // Wrong partner role (SUPPLIER used on RECEIPT) -> 422
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.suppId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-21',
        paymentMethod: 'BANK_TRANSFER',
        amount: '100.0000',
        customData: {},
        allocations: [],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // RECEIPT allocating to SUPPLIER_BILL -> 422
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.bothPartnerId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-21',
        paymentMethod: 'BANK_TRANSFER',
        amount: '100.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SUPPLIER_BILL',
            targetId: bill.id as string,
            allocatedAmount: '100.0000',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // DRAFT target invoice -> 409
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-21',
        paymentMethod: 'BANK_TRANSFER',
        amount: '100.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: draftInv.id as string,
            allocatedAmount: '100.0000',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Currency mismatch -> 422
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-21',
        paymentMethod: 'BANK_TRANSFER',
        currencyCode: 'SAR',
        amount: '100.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: usdInv.id as string,
            allocatedAmount: '100.0000',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Partner mismatch -> 422
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-21',
        paymentMethod: 'BANK_TRANSFER',
        amount: '100.0000',
        customData: {},
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: otherCustInv.id as string,
            allocatedAmount: '100.0000',
          },
        ],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Concurrent over-allocation: two drafts each allocating 1000 against invA (1150)
    const draft1 = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-21',
      paymentMethod: 'BANK_TRANSFER',
      amount: '1000.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: invA.id as string,
          allocatedAmount: '1000.0000',
        },
      ],
    });
    const draft2 = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-21',
      paymentMethod: 'BANK_TRANSFER',
      amount: '1000.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: invA.id as string,
          allocatedAmount: '1000.0000',
        },
      ],
    });

    await h.treasuryService.submitPayment(h.ctxs.financeCtx, draft1.id, {});
    await h.treasuryService.postPayment(h.ctxs.financeCtx, draft1.id, {});
    expect(
      h.state.salesDocs.find((d) => d.id === invA.id)?.paidAmount,
    ).toBe('1000.0000');

    await h.treasuryService.submitPayment(h.ctxs.financeCtx, draft2.id, {});
    const jeCountBefore = h.state.jeEntries.length;
    await expect(
      h.treasuryService.postPayment(h.ctxs.financeCtx, draft2.id, {}),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(
      h.state.salesDocs.find((d) => d.id === invA.id)?.paidAmount,
    ).toBe('1000.0000');
    expect(h.state.jeEntries.length).toBe(jeCountBefore);

    // Deterministic lock ordering check: allocations given in reverse order [invB, invA]
    // First clear invA paidAmount via reversal of draft1, then pay invB + invA
    await h.treasuryService.reversePayment(h.ctxs.financeCtx, draft1.id, {
      reason: 'Reset for lock order test',
    });
    h.state.lockOrderLog.length = 0;

    const multiPay = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-22',
      paymentMethod: 'BANK_TRANSFER',
      amount: '700.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: invB.id as string, // ...0002 first
          allocatedAmount: '300.0000',
        },
        {
          targetType: 'SALES_INVOICE',
          targetId: invA.id as string, // ...0001 second
          allocatedAmount: '400.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, multiPay.id, {});
    await h.treasuryService.postPayment(h.ctxs.financeCtx, multiPay.id, {});

    expect(h.state.lockOrderLog.map((l) => l.id)).toEqual([
      invA.id as string,
      invB.id as string,
    ]);
  });

  it('9. reversePayment restores paidAmount to 0.0000, creates contra JE, marks payment REVERSED, and blocks double-reversal (409)', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({ grandTotal: '1150.0000' });

    const pay = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-23',
      paymentMethod: 'BANK_TRANSFER',
      amount: '1150.0000',
      customData: {},
      allocations: [
        {
          targetType: 'SALES_INVOICE',
          targetId: inv.id as string,
          allocatedAmount: '1150.0000',
        },
      ],
    });
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, pay.id, {});
    const posted = await h.treasuryService.postPayment(
      h.ctxs.financeCtx,
      pay.id,
      {},
    );
    expect(inv.paidAmount).toBe('1150.0000');

    const reversed = await h.treasuryService.reversePayment(
      h.ctxs.financeCtx,
      pay.id,
      { reason: 'Bounced bank transfer' },
    );
    expect(reversed.status).toBe('REVERSED');
    expect(inv.paidAmount).toBe('0.0000');

    const origJe = h.state.jeEntries.find(
      (e) => e.id === posted.journalEntryId,
    );
    const contraJe = h.state.jeEntries.find(
      (e) => e.reversalOfEntryId === posted.journalEntryId,
    );
    expect(origJe?.status).toBe('REVERSED');
    expect(contraJe).toBeDefined();
    expect(origJe?.reversedByEntryId).toBe(contraJe?.id);

    // Double reversal blocked (409)
    await expect(
      h.treasuryService.reversePayment(h.ctxs.financeCtx, pay.id, {
        reason: 'Second attempt',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('10. Action DTO z.preprocess empty/undefined bodies & TreasuryController route/metadata contracts', () => {
    for (const schema of [
      workflowCommentBodySchema,
      postPaymentEntrySchema,
      reversePaymentEntrySchema,
    ]) {
      const pipe = new ZodValidationPipe(schema);
      expect(pipe.transform(undefined, { type: 'body' })).toEqual({});
      expect(pipe.transform(null, { type: 'body' })).toEqual({});
      expect(pipe.transform({}, { type: 'body' })).toEqual({});
    }

    // createPaymentEntryBodySchema keeps currencyCode and exchangeRate optional
    const createPipe = new ZodValidationPipe(createPaymentEntryBodySchema);
    const parsedCreate = createPipe.transform(
      {
        paymentType: 'RECEIPT',
        partnerId: randomUUID(),
        bankCashAccountId: randomUUID(),
        paymentDate: '2026-03-25',
        currencyCode: 'USD',
        amount: '100.0000',
      },
      { type: 'body' },
    ) as { currencyCode?: string; exchangeRate?: string };
    expect(parsedCreate.currencyCode).toBe('USD');
    expect(parsedCreate.exchangeRate).toBeUndefined();

    // createBankCashAccountBodySchema keeps currencyCode optional
    const bankPipe = new ZodValidationPipe(createBankCashAccountBodySchema);
    const parsedBank = bankPipe.transform(
      {
        code: 'BANK-01',
        nameEn: 'Bank 01',
        nameAr: 'بنك 01',
        accountType: 'BANK',
        glAccountId: randomUUID(),
      },
      { type: 'body' },
    ) as { currencyCode?: string };
    expect(parsedBank.currencyCode).toBeUndefined();

    // updatePaymentEntrySchema requires at least one field
    const updatePipe = new ZodValidationPipe(updatePaymentEntrySchema);
    expect(() => updatePipe.transform({}, { type: 'body' })).toThrow(
      BadRequestException,
    );

    // Controller route aliases and HTTP codes/permissions
    const proto = TreasuryController.prototype;
    expect(Reflect.getMetadata(PATH_METADATA, proto.listBankCashAccounts)).toEqual([
      'bank-cash-accounts',
      'accounts',
    ]);
    expect(
      Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, proto.listBankCashAccounts),
    ).toEqual([CORE_PERMISSIONS.treasury.accountRead]);
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.submitPayment)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.approvePayment)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.rejectPayment)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.postPayment)).toBe(
      HttpStatus.OK,
    );
    expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.reversePayment)).toBe(
      HttpStatus.OK,
    );
  });

  it('11. BRANCH/OWN scope isolation, updatePayment on DRAFT, and customData validation', async () => {
    const h = createTreasuryHarness({ withRequiredCustomField: true });
    const invRyd = h.seedSalesInvoice({
      branchId: h.ids.branchRydId,
      grandTotal: '400.0000',
    });

    // Missing required custom field 'payment_channel' rejected
    await expect(
      h.treasuryService.createPayment(h.ctxs.financeCtx, {
        paymentType: 'RECEIPT',
        partnerId: h.ids.custId,
        bankCashAccountId: h.ids.bankRydId,
        paymentDate: '2026-03-26',
        paymentMethod: 'BANK_TRANSFER',
        amount: '200.0000',
        customData: {},
        allocations: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Valid required custom field + unknown vertical key preserved (allowUnknownKeys: true)
    const rydPay = await h.treasuryService.createPayment(h.ctxs.financeCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.bankRydId,
      paymentDate: '2026-03-26',
      paymentMethod: 'BANK_TRANSFER',
      amount: '200.0000',
      customData: { payment_channel: 'WIRE', verticalJobRef: 'JOB-001' },
      allocations: [],
    });
    expect(rydPay.customData).toEqual({
      payment_channel: 'WIRE',
      verticalJobRef: 'JOB-001',
    });

    // Update DRAFT payment amount and allocations
    const updated = await h.treasuryService.updatePayment(
      h.ctxs.financeCtx,
      rydPay.id,
      {
        amount: '400.0000',
        allocations: [
          {
            targetType: 'SALES_INVOICE',
            targetId: invRyd.id as string,
            allocatedAmount: '400.0000',
          },
        ],
      },
    );
    expect(updated.amount).toBe('400.0000');
    expect(updated.allocations).toHaveLength(1);

    // Own-scoped user creates payment in RYD
    const ownPay = await h.treasuryService.createPayment(h.ctxs.ownCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.cashRydId,
      paymentDate: '2026-03-26',
      paymentMethod: 'CASH',
      amount: '50.0000',
      customData: { payment_channel: 'POS' },
      allocations: [],
    });

    // Own user sees only ownPay, not rydPay
    const ownList = await h.treasuryService.listPayments(h.ctxs.ownCtx, {
      page: 1,
      pageSize: 20,
    });
    expect(ownList.items.map((p) => p.id)).toEqual([ownPay.id]);
    await expect(
      h.treasuryService.getPaymentById(h.ctxs.ownCtx, rydPay.id),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Branch user (Jeddah) cannot read RYD payment
    await expect(
      h.treasuryService.getPaymentById(h.ctxs.jeddahCtx, rydPay.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const jedList = await h.treasuryService.listPayments(h.ctxs.jeddahCtx, {
      page: 1,
      pageSize: 20,
    });
    expect(jedList.items).toHaveLength(0);

    // Jeddah user creating payment uses CASH-JED and gets PAY-JED sequence
    const jedPay = await h.treasuryService.createPayment(h.ctxs.jeddahCtx, {
      paymentType: 'RECEIPT',
      partnerId: h.ids.custId,
      bankCashAccountId: h.ids.cashJedId,
      paymentDate: '2026-03-26',
      paymentMethod: 'CASH',
      amount: '75.0000',
      customData: { payment_channel: 'POS' },
      allocations: [],
    });
    expect(jedPay.docNumber).toBe('PAY-JED-2026-00001');
    expect(jedPay.branchId).toBe(h.ids.branchJedId);

    // Cannot update after submit/post
    await h.treasuryService.submitPayment(h.ctxs.financeCtx, rydPay.id, {});
    await expect(
      h.treasuryService.updatePayment(h.ctxs.financeCtx, rydPay.id, {
        memo: 'Too late',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('12. listBankCashAccountsQuerySchema parses query booleans strictly and excludes inactive accounts on ?includeInactive=false / ?includeInactive=0', async () => {
    const h = createTreasuryHarness();
    const queryPipe = new ZodValidationPipe<ListBankCashAccountsQueryDto>(
      listBankCashAccountsQuerySchema,
    );

    const parsedFalseStr = queryPipe.transform(
      { includeInactive: 'false' },
      { type: 'query' },
    );
    const parsedZeroStr = queryPipe.transform(
      { includeInactive: '0' },
      { type: 'query' },
    );
    const parsedTrueStr = queryPipe.transform(
      { includeInactive: 'true' },
      { type: 'query' },
    );
    const parsedOneStr = queryPipe.transform(
      { includeInactive: '1' },
      { type: 'query' },
    );
    const parsedOmitted = queryPipe.transform({}, { type: 'query' });
    const parsedEmpty = queryPipe.transform(
      { includeInactive: '' },
      { type: 'query' },
    );
    const parsedTrueBool = queryPipe.transform(
      { includeInactive: true },
      { type: 'query' },
    );
    const parsedFalseBool = queryPipe.transform(
      { includeInactive: false },
      { type: 'query' },
    );

    expect(parsedFalseStr.includeInactive).toBe(false);
    expect(parsedZeroStr.includeInactive).toBe(false);
    expect(parsedTrueStr.includeInactive).toBe(true);
    expect(parsedOneStr.includeInactive).toBe(true);
    expect(parsedOmitted.includeInactive).toBe(false);
    expect(parsedEmpty.includeInactive).toBe(false);
    expect(parsedTrueBool.includeInactive).toBe(true);
    expect(parsedFalseBool.includeInactive).toBe(false);

    expect(() =>
      queryPipe.transform({ includeInactive: 'maybe' }, { type: 'query' }),
    ).toThrow(BadRequestException);
    expect(() =>
      queryPipe.transform({ includeInactive: 'invalid' }, { type: 'query' }),
    ).toThrow(BadRequestException);

    // Deactivate an account and verify listBankCashAccounts honors parsed query values
    const inactiveAcc = await h.treasuryService.createBankCashAccount(
      h.ctxs.financeCtx,
      {
        code: 'BANK-INACT',
        nameEn: 'Deactivated Bank',
        nameAr: 'بنك معطل',
        accountType: 'BANK',
        glAccountId: h.ids.accBankId,
      },
    );
    await h.treasuryService.updateBankCashAccount(
      h.ctxs.financeCtx,
      inactiveAcc.id,
      { isActive: false },
    );

    const listOnFalse = await h.treasuryService.listBankCashAccounts(
      h.ctxs.financeCtx,
      parsedFalseStr,
    );
    expect(listOnFalse.items.some((a) => a.code === 'BANK-INACT')).toBe(false);

    const listOnZero = await h.treasuryService.listBankCashAccounts(
      h.ctxs.financeCtx,
      parsedZeroStr,
    );
    expect(listOnZero.items.some((a) => a.code === 'BANK-INACT')).toBe(false);

    const listOnOmitted = await h.treasuryService.listBankCashAccounts(
      h.ctxs.financeCtx,
      parsedOmitted,
    );
    expect(listOnOmitted.items.some((a) => a.code === 'BANK-INACT')).toBe(
      false,
    );

    const listOnTrue = await h.treasuryService.listBankCashAccounts(
      h.ctxs.financeCtx,
      parsedTrueStr,
    );
    expect(listOnTrue.items.some((a) => a.code === 'BANK-INACT')).toBe(true);

    const listOnOne = await h.treasuryService.listBankCashAccounts(
      h.ctxs.financeCtx,
      parsedOneStr,
    );
    expect(listOnOne.items.some((a) => a.code === 'BANK-INACT')).toBe(true);
  });
});

describe('TreasuryService hardening (Tier 5 / R2 ledger core)', () => {
  const baseReceipt = (h: ReturnType<typeof createTreasuryHarness>) => ({
    paymentType: 'RECEIPT' as const,
    partnerId: h.ids.custId,
    bankCashAccountId: h.ids.bankRydId,
    paymentDate: '2026-03-18',
    paymentMethod: 'BANK_TRANSFER' as const,
    amount: '50000.0000',
    customData: {},
    allocations: [],
  });

  async function createUsdBank(h: ReturnType<typeof createTreasuryHarness>) {
    return h.treasuryService.createBankCashAccount(h.ctxs.adminCtx, {
      code: 'BANK-USD',
      nameEn: 'USD Bank',
      nameAr: 'بنك دولار',
      accountType: 'BANK',
      glAccountId: h.ids.accBankId,
      currencyCode: 'USD',
    });
  }

  async function settle(
    h: ReturnType<typeof createTreasuryHarness>,
    dto: Parameters<ReturnType<typeof createTreasuryHarness>['treasuryService']['createPayment']>[1],
  ) {
    const created = await h.treasuryService.createPayment(h.ctxs.adminCtx, dto);
    await h.treasuryService.submitPayment(h.ctxs.adminCtx, created.id, {});
    return h.treasuryService.postPayment(h.ctxs.adminCtx, created.id, {});
  }

  it('B1: a base-currency payment can only carry exchangeRate 1.000000 (create and PATCH); the approval threshold cannot be dodged', async () => {
    const h = createTreasuryHarness();

    // 50,000 SAR with rate 0.1 used to yield baseAmount 5,000 (< 10,000 approval threshold)
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        exchangeRate: '0.100000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        currencyCode: 'SAR',
        exchangeRate: '50.000000',
      }),
    ).rejects.toThrow(/exchangeRate 1\.000000/);
    expect(h.state.payments).toHaveLength(0);

    // explicit 1 / 1.000000 is accepted and the base amount equals the amount
    for (const rate of ['1', '1.000000']) {
      const ok = await h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        exchangeRate: rate,
      });
      expect(ok.exchangeRate).toBe('1.000000');
      expect(ok.baseAmount).toBe('50000.0000');
    }

    // a 50k payment is therefore routed to approval like any other
    const draft = h.state.payments[0]!;
    const submitted = await h.treasuryService.submitPayment(
      h.ctxs.adminCtx,
      draft.id as string,
      {},
    );
    expect(submitted.status).toBe('PENDING_APPROVAL');

    // PATCH cannot re-introduce a forged rate on a base-currency draft
    const fresh = await h.treasuryService.createPayment(h.ctxs.adminCtx, {
      ...baseReceipt(h),
      amount: '100.0000',
    });
    await expect(
      h.treasuryService.updatePayment(h.ctxs.adminCtx, fresh.id, {
        exchangeRate: '0.010000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    const patched = await h.treasuryService.updatePayment(h.ctxs.adminCtx, fresh.id, {
      amount: '60000.0000',
    });
    expect(patched.baseAmount).toBe('60000.0000');
  });

  it('m5: payment currency must equal the bank/cash account currency (create, PATCH, and when omitted it defaults to the account currency)', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);

    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        amount: '100.0000',
        currencyCode: 'USD', // SAR bank
      }),
    ).rejects.toThrow(/must equal the currency of bank\/cash account 'BANK-RYD'/);
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        amount: '100.0000',
        bankCashAccountId: usdBank.id,
        currencyCode: 'SAR', // USD bank
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const defaulted = await h.treasuryService.createPayment(h.ctxs.adminCtx, {
      ...baseReceipt(h),
      amount: '100.0000',
      bankCashAccountId: usdBank.id,
    });
    expect(defaulted.currencyCode).toBe('USD');
    expect(defaulted.exchangeRate).toBe('3.750000');

    await expect(
      h.treasuryService.updatePayment(h.ctxs.adminCtx, defaulted.id, {
        bankCashAccountId: h.ids.bankRydId,
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // post-time guard (legacy draft whose currency no longer matches its account)
    const legacy = await h.treasuryService.createPayment(h.ctxs.adminCtx, {
      ...baseReceipt(h),
      amount: '100.0000',
    });
    h.state.payments.find((p) => p.id === legacy.id)!.currencyCode = 'USD';
    await h.treasuryService.submitPayment(h.ctxs.adminCtx, legacy.id, {});
    await expect(
      h.treasuryService.postPayment(h.ctxs.adminCtx, legacy.id, {}),
    ).rejects.toThrow(/must equal the currency/);
  });

  it('m2: payment amounts and base amounts that would overflow numeric(19,4) are rejected with 422', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        amount: '1000000000000000.0000',
      }),
    ).rejects.toThrow(/maximum supported value/);
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        bankCashAccountId: usdBank.id,
        currencyCode: 'USD',
        amount: '500000000000000.0000', // x 3.75 > 1e15
      }),
    ).rejects.toThrow(/base amount exceeds/);
    expect(h.state.payments).toHaveLength(0);
  });

  it('allocation checks use the open balance grandTotal - paidAmount - creditedAmount (create and post)', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({
      grandTotal: '1150.0000',
      paidAmount: '100.0000',
      creditedAmount: '150.0000',
    });
    const alloc = (amount: string) => [
      { targetType: 'SALES_INVOICE' as const, targetId: inv.id as string, allocatedAmount: amount },
    ];
    // open balance = 1150 - 100 - 150 = 900
    await expect(
      h.treasuryService.createPayment(h.ctxs.adminCtx, {
        ...baseReceipt(h),
        amount: '901.0000',
        allocations: alloc('901.0000'),
      }),
    ).rejects.toThrow(/exceeds open balance 900\.0000/);
    const ok = await h.treasuryService.createPayment(h.ctxs.adminCtx, {
      ...baseReceipt(h),
      amount: '900.0000',
      allocations: alloc('900.0000'),
    });

    // a credit note posted after the draft shrinks the open balance: post-time guard catches it
    // (the harness restores row snapshots after a rejected transaction, so re-read the live row)
    const liveInv = () => h.state.salesDocs.find((d) => d.id === inv.id)!;
    liveInv().creditedAmount = '200.0000';
    await h.treasuryService.submitPayment(h.ctxs.adminCtx, ok.id, {});
    await expect(
      h.treasuryService.postPayment(h.ctxs.adminCtx, ok.id, {}),
    ).rejects.toThrow(/exceeds open balance 850\.0000/);
    expect(liveInv().paidAmount).toBe('100.0000');
  });

  it('M9: a USD receipt settling a USD 3.75 invoice at 3.80 relieves AR at 3.75 and books the realized FX gain', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    const inv = h.seedSalesInvoice({
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      grandTotal: '1000.0000',
    });
    const posted = await settle(h, {
      ...baseReceipt(h),
      bankCashAccountId: usdBank.id,
      currencyCode: 'USD',
      exchangeRate: '3.800000',
      amount: '1000.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: inv.id as string, allocatedAmount: '1000.0000' },
      ],
    });
    const lines = h.state.jeLines.filter((l) => l.journalEntryId === posted.journalEntryId);
    const ar = lines.filter((l) => l.accountId === h.ids.accArId);
    expect(ar).toHaveLength(1);
    expect(ar[0]).toMatchObject({ exchangeRate: '3.750000', credit: '1000.0000', baseCredit: '3750.0000' });
    const bank = lines.find((l) => l.accountId === h.ids.accBankId)!;
    expect(bank).toMatchObject({ exchangeRate: '3.800000', baseDebit: '3800.0000' });
    const fx = lines.find((l) => l.accountId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210')!;
    expect(fx).toMatchObject({ baseCredit: '50.0000', baseDebit: '0.0000' });
    expect(fx.description).toMatch(/Realized FX gain\/loss/);
    // Dr bank 3800 = Cr AR 3750 + Cr FX gain 50
    const totalDebit = lines.reduce((a, l) => a + Number(l.baseDebit), 0);
    const totalCredit = lines.reduce((a, l) => a + Number(l.baseCredit), 0);
    expect(totalDebit).toBeCloseTo(totalCredit, 4);
    // the invoice AR (Dr 3750 at 3.75) plus this credit nets to exactly zero
    expect(3750 - Number(ar[0]!.baseCredit)).toBe(0);
    expect(inv.paidAmount).toBe('1000.0000');
  });

  it('M9: a USD receipt at a lower rate (3.70 vs 3.75) books a realized FX loss', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    const inv = h.seedSalesInvoice({
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      grandTotal: '1000.0000',
    });
    const posted = await settle(h, {
      ...baseReceipt(h),
      bankCashAccountId: usdBank.id,
      currencyCode: 'USD',
      exchangeRate: '3.700000',
      amount: '1000.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: inv.id as string, allocatedAmount: '1000.0000' },
      ],
    });
    const lines = h.state.jeLines.filter((l) => l.journalEntryId === posted.journalEntryId);
    const fx = lines.find((l) => l.accountId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5220')!;
    expect(fx).toMatchObject({ baseDebit: '50.0000', baseCredit: '0.0000' });
    expect(lines.find((l) => l.accountId === h.ids.accArId)).toMatchObject({
      baseCredit: '3750.0000',
    });
  });

  it('M9: supplier-bill payments mirror it (AP relieved at the bill rate; paying at 3.70 vs 3.75 is a gain)', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    const bill = h.seedSupplierBill({
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      grandTotal: '1000.0000',
    });
    const posted = await settle(h, {
      ...baseReceipt(h),
      paymentType: 'PAYMENT',
      partnerId: h.ids.suppId,
      bankCashAccountId: usdBank.id,
      currencyCode: 'USD',
      exchangeRate: '3.700000',
      amount: '1000.0000',
      allocations: [
        { targetType: 'SUPPLIER_BILL', targetId: bill.id as string, allocatedAmount: '1000.0000' },
      ],
    });
    const lines = h.state.jeLines.filter((l) => l.journalEntryId === posted.journalEntryId);
    expect(lines.find((l) => l.accountId === h.ids.accApId)).toMatchObject({
      baseDebit: '3750.0000',
      exchangeRate: '3.750000',
    });
    expect(lines.find((l) => l.accountId === h.ids.accBankId)).toMatchObject({
      baseCredit: '3700.0000',
    });
    expect(
      lines.find((l) => l.accountId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210'),
    ).toMatchObject({ baseCredit: '50.0000' });
  });

  it('M9: allocations to invoices booked at different rates plus an on-account remainder each settle at their own rate', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    const invA = h.seedSalesInvoice({ currencyCode: 'USD', exchangeRate: '3.750000', grandTotal: '400.0000' });
    const invB = h.seedSalesInvoice({ currencyCode: 'USD', exchangeRate: '3.800000', grandTotal: '300.0000' });
    const posted = await settle(h, {
      ...baseReceipt(h),
      bankCashAccountId: usdBank.id,
      currencyCode: 'USD',
      exchangeRate: '3.800000',
      amount: '800.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: invA.id as string, allocatedAmount: '400.0000' },
        { targetType: 'SALES_INVOICE', targetId: invB.id as string, allocatedAmount: '300.0000' },
      ],
    });
    const lines = h.state.jeLines.filter((l) => l.journalEntryId === posted.journalEntryId);
    const arLines = lines.filter((l) => l.accountId === h.ids.accArId);
    // 400 @ 3.75 = 1500 ; (300 + 100 on-account) @ 3.80 = 1520 (same rate => merged)
    const byRate = Object.fromEntries(arLines.map((l) => [l.exchangeRate as string, l.baseCredit]));
    expect(byRate).toEqual({ '3.750000': '1500.0000', '3.800000': '1520.0000' });
    // bank 800 @ 3.80 = 3040 ; AR total 3020 ; gain 20
    expect(lines.find((l) => l.accountId === 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210')).toMatchObject({
      baseCredit: '20.0000',
    });
  });

  it('M9: a base-currency settlement keeps the plain two-line entry (no FX line)', async () => {
    const h = createTreasuryHarness();
    const inv = h.seedSalesInvoice({ grandTotal: '1150.0000' });
    const posted = await settle(h, {
      ...baseReceipt(h),
      amount: '1150.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: inv.id as string, allocatedAmount: '1150.0000' },
      ],
    });
    const lines = h.state.jeLines.filter((l) => l.journalEntryId === posted.journalEntryId);
    expect(lines).toHaveLength(2);
  });

  it('M9: reversing the payment mirrors the FX line (contra at original rates)', async () => {
    const h = createTreasuryHarness();
    const usdBank = await createUsdBank(h);
    const inv = h.seedSalesInvoice({ currencyCode: 'USD', exchangeRate: '3.750000', grandTotal: '1000.0000' });
    const posted = await settle(h, {
      ...baseReceipt(h),
      bankCashAccountId: usdBank.id,
      currencyCode: 'USD',
      exchangeRate: '3.800000',
      amount: '1000.0000',
      allocations: [
        { targetType: 'SALES_INVOICE', targetId: inv.id as string, allocatedAmount: '1000.0000' },
      ],
    });
    await h.treasuryService.reversePayment(h.ctxs.adminCtx, posted.id, {});
    const net = h.state.jeLines.reduce((a, l) => a + Number(l.baseDebit) - Number(l.baseCredit), 0);
    expect(net).toBeCloseTo(0, 4);
    expect(inv.paidAmount).toBe('0.0000');
  });

  it('DTO: allocation arrays and customData are bounded', () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const many = Array.from({ length: 201 }, (_, i) => ({
      targetType: 'SALES_INVOICE',
      targetId: uuid(i + 1),
      allocatedAmount: '0.0100',
    }));
    const base = {
      paymentType: 'RECEIPT',
      partnerId: uuid(9001),
      bankCashAccountId: uuid(9002),
      paymentDate: '2026-03-18',
      amount: '10000.0000',
    };
    expect(createPaymentEntryBodySchema.safeParse({ ...base, allocations: many }).success).toBe(false);
    expect(
      createPaymentEntryBodySchema.safeParse({ ...base, allocations: many.slice(0, 5) }).success,
    ).toBe(true);
    const bigCustom = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`k${i}`, i]));
    expect(createPaymentEntryBodySchema.safeParse({ ...base, customData: bigCustom }).success).toBe(false);
    expect(updatePaymentEntrySchema.safeParse({ customData: bigCustom }).success).toBe(false);
    expect(updatePaymentEntrySchema.safeParse({ allocations: many }).success).toBe(false);
  });
});
