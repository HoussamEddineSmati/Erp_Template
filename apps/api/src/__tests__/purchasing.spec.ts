import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  accounts,
  branches,
  companies,
  customFieldDefinitions,
  journalEntries,
  journalEntryLines,
  partners,
  purchaseDocumentLines,
  purchaseDocuments,
  stockBalances,
  stockLedgerEntries,
  workflowDefinitions,
  workflowSteps,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  addMoney,
  roundMoney,
  roundQty,
  subMoney,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_ANY_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import type { AuditService } from '../modules/core/audit/audit.service';
import { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import { WorkflowService } from '../modules/core/workflow/workflow.service';
import type { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';
import { StockLedgerService } from '../modules/domains/inventory/stock-ledger.service';
import type { WarehousesService } from '../modules/domains/inventory/warehouses.service';
import type { MasterDataService } from '../modules/domains/master-data/master-data.service';
import { PurchasingController } from '../modules/domains/purchasing/purchasing.controller';
import {
  createPurchaseDocumentBodySchema,
  postPurchaseDocumentSchema,
  reversePurchaseDocumentSchema,
  updatePurchaseDocumentSchema,
  workflowCommentBodySchema,
} from '../modules/domains/purchasing/purchasing.dto';
import { PurchasingService } from '../modules/domains/purchasing/purchasing.service';
import { handleLineageQuery } from './commercial-lineage-mock';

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

function extractValues(node: unknown): unknown[] {
  const vals: unknown[] = [];
  function walk(n: unknown) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) {
      for (const item of n) walk(item);
      return;
    }
    const rec = n as {
      queryChunks?: unknown[];
      value?: unknown;
      encoder?: unknown;
    };
    if (Array.isArray(rec.queryChunks)) {
      for (const c of rec.queryChunks) walk(c);
      return;
    }
    if (rec.encoder !== undefined && rec.value !== undefined) {
      if (Array.isArray(rec.value)) {
        vals.push(...rec.value);
      } else {
        vals.push(rec.value);
      }
    }
  }
  walk(node);
  return vals;
}

function createPurchasingHarness(opts?: {
  withRequiredCustomField?: boolean;
  fiscalPeriodOpen?: boolean;
}) {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';
  const whRydId = '31111111-1111-4111-8111-111111111111';
  const whJedId = '32222222-2222-4222-8222-222222222222';

  const adminUserId = '44444444-4444-4444-8444-444444444441';
  const financeUserId = '44444444-4444-4444-8444-444444444442';
  const jeddahUserId = '44444444-4444-4444-8444-444444444443';
  const accountantUserId = '44444444-4444-4444-8444-444444444444';
  const inventoryMgrUserId = '44444444-4444-4444-8444-444444444445';
  const purchasingUserId = '44444444-4444-4444-8444-444444444446';
  const ownUserId = '44444444-4444-4444-8444-444444444499';

  const roleAdminId = '55555555-5555-4555-8555-555555555551';
  const roleFinanceMgrId = '55555555-5555-4555-8555-555555555552';
  const roleSalesUserId = '55555555-5555-4555-8555-555555555553';
  const rolePurchasingUserId = '55555555-5555-4555-8555-555555555554';
  const roleInventoryMgrId = '55555555-5555-4555-8555-555555555555';

  const custId = '66666666-6666-4666-8666-666666666601';
  const suppId = '66666666-6666-4666-8666-666666666602';
  const bothPartnerId = '66666666-6666-4666-8666-666666666603';

  const uomPcsId = '77777777-7777-4777-8777-777777777701';
  const uomBoxId = '77777777-7777-4777-8777-777777777702';
  const uomHrId = '77777777-7777-4777-8777-777777777703';

  const stockItemId = '88888888-8888-4888-8888-888888888801';
  const serviceItemId = '88888888-8888-4888-8888-888888888802';

  const vat15Id = '99999999-9999-4999-8999-999999999915';
  const vat0Id = '99999999-9999-4999-8999-999999999900';

  const accInvId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1130';
  const accVatInId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1140';
  const accApId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa2110';
  const accGrniId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa2120';
  const accFxGainId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210';
  const accCogsId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5110';
  const accInvAdjId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5120';
  const accExpenseId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5210';
  const accFxLossId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5220';

  const wfPurchaseOrderId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002';

  const companyRow = {
    id: companyId,
    code: 'ALNOOR',
    nameEn: 'Al-Noor Trading Co.',
    nameAr: 'شركة النور للتجارة',
    baseCurrencyCode: 'SAR',
    taxNumber: '300000000000003',
    allowNegativeStock: false,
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

  const warehouseRows = [
    {
      id: whRydId,
      companyId,
      branchId: branchRydId,
      code: 'WH-RYD',
      isActive: true,
    },
    {
      id: whJedId,
      companyId,
      branchId: branchJedId,
      code: 'WH-JED',
      isActive: true,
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
      arAccountId: null,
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
      branchId: branchJedId,
      code: 'PART-001',
      partnerType: 'BOTH',
      nameEn: 'United Logistics',
      nameAr: 'المتحدة للوجستيات',
      arAccountId: null,
      apAccountId: accApId,
      isActive: true,
    },
  ];

  const itemRows = [
    {
      id: stockItemId,
      companyId,
      sku: 'ITEM-001',
      nameEn: 'Laptop Pro 15',
      nameAr: 'حاسب محمول',
      categoryId: 'cat-stock',
      baseUomId: uomPcsId,
      itemType: 'STOCK' as const,
      standardCost: '150.0000',
      allowNegativeStock: false,
      isActive: true,
    },
    {
      id: serviceItemId,
      companyId,
      sku: 'ITEM-003',
      nameEn: 'ERP Consulting Hour',
      nameAr: 'ساعة استشارات',
      categoryId: 'cat-svc',
      baseUomId: uomHrId,
      itemType: 'SERVICE' as const,
      standardCost: '0.0000',
      allowNegativeStock: false,
      isActive: true,
    },
  ];

  const accountRows = [
    {
      id: accInvId,
      companyId,
      code: '1130',
      nameEn: 'Inventory',
      accountType: 'ASSET',
      subType: 'INVENTORY',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accVatInId,
      companyId,
      code: '1140',
      nameEn: 'VAT Input (Recoverable)',
      accountType: 'ASSET',
      subType: 'VAT_INPUT',
      isGroup: false,
      requiresPartner: false,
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
      id: accGrniId,
      companyId,
      code: '2120',
      nameEn: 'Goods Received Not Invoiced',
      accountType: 'LIABILITY',
      subType: 'GRNI',
      isGroup: false,
      requiresPartner: false,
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
      id: accCogsId,
      companyId,
      code: '5110',
      nameEn: 'Cost of Goods Sold',
      accountType: 'EXPENSE',
      subType: 'COGS',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accInvAdjId,
      companyId,
      code: '5120',
      nameEn: 'Inventory Adjustment',
      accountType: 'EXPENSE',
      subType: 'INVENTORY_ADJ',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: accExpenseId,
      companyId,
      code: '5210',
      nameEn: 'General & Admin Expenses',
      accountType: 'EXPENSE',
      subType: null,
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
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
  ];

  const wfDefs = [
    {
      id: wfPurchaseOrderId,
      companyId,
      docType: 'PURCHASE_ORDER',
      nameEn: 'High-Value Purchase Order Approval',
      nameAr: 'اعتماد أوامر الشراء عالية القيمة',
      minAmount: '5000.0000',
      isActive: true,
    },
  ];

  const wfSteps = [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccc0002',
      workflowDefinitionId: wfPurchaseOrderId,
      stepOrder: 1,
      roleId: roleFinanceMgrId,
      actionLabelEn: 'Finance Manager Approval',
      actionLabelAr: 'اعتماد المدير المالي',
      requireComment: false,
    },
  ];

  const cfDefs: Array<Record<string, unknown>> = opts?.withRequiredCustomField
    ? [
        {
          id: 'cf-req-purch-1',
          companyId,
          entityType: 'purchase_document',
          fieldKey: 'cost_center',
          fieldType: 'SELECT',
          labelEn: 'Cost Center',
          labelAr: 'مركز التكلفة',
          isRequired: true,
          validationRules: { options: ['CC_OPS', 'CC_IT'] },
          sortOrder: 1,
          isActive: true,
        },
      ]
    : [];

  let purchaseDocs: Array<Record<string, unknown>> = [];
  let purchaseLines: Array<Record<string, unknown>> = [];
  let balances: Array<Record<string, unknown>> = [];
  let stockLedger: Array<Record<string, unknown>> = [];
  let jeEntries: Array<Record<string, unknown>> = [];
  let jeLines: Array<Record<string, unknown>> = [];
  let auditLogs: Array<Record<string, unknown>> = [];
  let seqCounters: Record<string, number> = {};
  const fiscalPeriodOpen = opts?.fiscalPeriodOpen ?? true;

  const exec = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlTextAndParams(sqlQuery);
      const lineage = handleLineageQuery('purchase', text, params, purchaseDocs, purchaseLines);
      if (lineage) return lineage;
      if (text.includes('INSERT INTO stock_balances')) {
        const [cId, wId, iId] = params as [string, string, string];
        const exists = balances.find(
          (b) =>
            b.companyId === cId && b.warehouseId === wId && b.itemId === iId,
        );
        if (!exists) {
          balances.push({
            id: randomUUID(),
            companyId: cId,
            warehouseId: wId,
            itemId: iId,
            qtyOnHand: '0.000000',
            avgUnitCost: '0.0000',
            totalValue: '0.0000',
            updatedAt: new Date(),
          });
        }
        return { rows: [] };
      }

      if (text.includes('FROM stock_balances') && text.includes('FOR UPDATE')) {
        const [cId, wId, iId] = params as [string, string, string];
        const match = balances.find(
          (b) =>
            b.companyId === cId && b.warehouseId === wId && b.itemId === iId,
        );
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  qty_on_hand: match.qtyOnHand,
                  avg_unit_cost: match.avgUnitCost,
                  total_value: match.totalValue,
                },
              ]
            : [],
        };
      }

      if (
        text.includes('FROM purchase_documents') &&
        text.includes('FOR UPDATE')
      ) {
        const [docId, cId] = params as [string, string];
        const match = purchaseDocs.find(
          (d) => d.id === docId && d.companyId === cId,
        );
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  doc_type: match.docType,
                  doc_number: match.docNumber,
                  supplier_invoice_no: match.supplierInvoiceNo ?? null,
                  source_document_id: match.sourceDocumentId ?? null,
                  partner_id: match.partnerId,
                  warehouse_id: match.warehouseId ?? null,
                  doc_date: match.docDate,
                  due_date: match.dueDate ?? null,
                  status: match.status,
                  current_workflow_step: match.currentWorkflowStep ?? 0,
                  currency_code: match.currencyCode,
                  exchange_rate: match.exchangeRate,
                  subtotal: match.subtotal,
                  discount_amount: match.discountAmount,
                  tax_total: match.taxTotal,
                  grand_total: match.grandTotal,
                  paid_amount: match.paidAmount,
                  credited_amount: match.creditedAmount ?? '0.0000',
                  journal_entry_id: match.journalEntryId ?? null,
                  reversed_by_document_id: match.reversedByDocumentId ?? null,
                  notes: match.notes ?? null,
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

      if (text.includes('FROM journal_entries') && text.includes('FOR UPDATE')) {
        const [entryId, cId] = params as [string, string];
        const match = jeEntries.find(
          (e) => e.id === entryId && e.companyId === cId,
        );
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
        const filterRows = (
          vals: unknown[],
          sqlText = '',
        ): Array<Record<string, unknown>> => {
          if (table === companies) {
            return companyRow.id === vals[0] ? [companyRow] : [];
          }
          if (table === branches) {
            if (vals.length >= 2 && vals[1] === companyId) {
              return branchRows.filter(
                (b) => b.id === vals[0] && b.companyId === companyId,
              );
            }
            return branchRows.filter(
              (b) => b.companyId === vals[0] && b.isActive,
            );
          }
          if (table === accounts) {
            const first = vals[0];
            if (Array.isArray(first) || vals.length > 1) {
              if (vals.includes(true) && vals.includes(false)) {
                return accountRows.filter((a) => a.isActive && !a.isGroup);
              }
              const ids = vals.filter((v) => typeof v === 'string');
              return accountRows.filter((a) => ids.includes(a.id));
            }
            return accountRows;
          }
          if (table === partners) {
            const pId = vals.find(
              (v) => typeof v === 'string' && v.startsWith('6666'),
            );
            if (pId) {
              return partnerRows.filter((p) => p.id === pId);
            }
            return partnerRows;
          }
          if (table === customFieldDefinitions) {
            return cfDefs.filter((d) => d.isActive === true);
          }
          if (table === workflowDefinitions) {
            const docTypeVal = vals.find(
              (v) => typeof v === 'string' && v !== companyId,
            );
            return wfDefs.filter(
              (d) => d.docType === docTypeVal && d.isActive === true,
            );
          }
          if (table === workflowSteps) {
            const ids = vals.filter((v) => typeof v === 'string');
            return wfSteps.filter((s) => ids.includes(s.workflowDefinitionId));
          }
          if (table === purchaseDocuments) {
            if (
              vals.some(
                (v) =>
                  typeof v === 'string' &&
                  purchaseDocs.some((d) => d.id === v),
              )
            ) {
              const docId = vals.find((v) =>
                purchaseDocs.some((d) => d.id === v),
              );
              return purchaseDocs.filter(
                (d) => d.id === docId && d.companyId === companyId,
              );
            }
            return purchaseDocs.filter((d) => {
              if (d.companyId !== companyId) return false;
              const docTypes = vals.filter((v) =>
                ['ORDER', 'RECEIPT', 'BILL', 'DEBIT_NOTE'].includes(String(v)),
              );
              if (docTypes.length > 0 && !docTypes.includes(d.docType)) {
                return false;
              }
              const branchIds = vals.filter(
                (v): v is string => v === branchRydId || v === branchJedId,
              );
              if (
                branchIds.length > 0 &&
                !branchIds.includes(String(d.branchId))
              ) {
                return false;
              }
              const userIds = vals.filter((v) =>
                [
                  adminUserId,
                  financeUserId,
                  jeddahUserId,
                  accountantUserId,
                  inventoryMgrUserId,
                  purchasingUserId,
                  ownUserId,
                ].includes(String(v)),
              );
              if (userIds.length > 0 && !userIds.includes(d.createdByUserId)) {
                return false;
              }
              const searchMatch = /ILIKE/i.test(sqlText)
                ? vals.find(
                    (v) =>
                      typeof v === 'string' &&
                      v.startsWith('%') &&
                      v.endsWith('%'),
                  )
                : undefined;
              if (typeof searchMatch === 'string') {
                const needle = searchMatch.slice(1, -1).toLowerCase();
                const hay = [
                  String(d.docNumber ?? ''),
                  String(d.supplierInvoiceNo ?? ''),
                  String(d.notes ?? ''),
                ]
                  .join(' ')
                  .toLowerCase();
                if (!hay.includes(needle)) {
                  return false;
                }
              }
              return true;
            });
          }
          if (table === purchaseDocumentLines) {
            const docId = vals[0];
            return purchaseLines.filter((l) => l.documentId === docId);
          }
          if (table === stockLedgerEntries) {
            const cId = vals[0];
            const vType = vals[1];
            const vId = vals[2];
            if (typeof vType === 'string' && typeof vId === 'string') {
              return stockLedger.filter(
                (e) =>
                  e.companyId === cId &&
                  e.voucherType === vType &&
                  e.voucherId === vId &&
                  (vals.includes(false) ? !e.isReversal : true),
              );
            }
            const ids = vals.filter(
              (v) => typeof v === 'string' && v !== companyId,
            );
            return stockLedger.filter(
              (e) =>
                e.companyId === companyId &&
                typeof e.reversalOfEntryId === 'string' &&
                ids.includes(e.reversalOfEntryId),
            );
          }
          if (table === journalEntries) {
            const idVal = vals.find(
              (v) => typeof v === 'string' && v !== companyId,
            );
            return jeEntries.filter(
              (e) => e.id === idVal && e.companyId === companyId,
            );
          }
          if (table === journalEntryLines) {
            const entryId = vals[0];
            return jeLines.filter((l) => l.journalEntryId === entryId);
          }
          return [];
        };

        return {
          where: vi.fn((whereNode: unknown) => {
            const vals = extractValues(whereNode);
            const { text: sqlText, params: sqlParams } =
              extractSqlTextAndParams(whereNode);
            const mergedVals = [...vals, ...sqlParams];
            const matched = filterRows(mergedVals, sqlText);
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
              p.limit = vi.fn((n: number) => ({
                offset: vi.fn(async (o: number) => ordered.slice(o, o + n)),
              }));
              return p;
            });

            resultPromise.limit = vi.fn(async (n: number) =>
              matched.slice(0, n),
            );
            resultPromise.orderBy =
              orderByFn as unknown as typeof resultPromise.orderBy;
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
          if (table === purchaseDocuments) purchaseDocs.push(rec);
          else if (table === purchaseDocumentLines) purchaseLines.push(rec);
          else if (table === stockLedgerEntries) stockLedger.push(rec);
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
          const vals = extractValues(whereNode);
          const idVal = vals[0] as string;
          const updated: Array<Record<string, unknown>> = [];
          const targetArr =
            table === purchaseDocuments
              ? purchaseDocs
              : table === stockBalances
                ? balances
                : table === journalEntries
                  ? jeEntries
                  : [];
          for (const row of targetArr) {
            if (row.id === idVal) {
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
        const vals = extractValues(whereNode);
        const docId = vals[0];
        if (table === purchaseDocumentLines) {
          purchaseLines = purchaseLines.filter((l) => l.documentId !== docId);
        }
        return [];
      }),
    })),
  };

  const mockDb = {
    ...exec,
    transaction: vi.fn(
      async (cb: (tx: ErpTransaction) => Promise<unknown>) => {
        const snapPurchaseDocs = structuredClone(purchaseDocs);
        const snapPurchaseLines = structuredClone(purchaseLines);
        const snapBalances = structuredClone(balances);
        const snapStockLedger = structuredClone(stockLedger);
        const snapJeEntries = structuredClone(jeEntries);
        const snapJeLines = structuredClone(jeLines);
        const snapAuditLogs = structuredClone(auditLogs);
        const snapSeqCounters = { ...seqCounters };
        try {
          return await cb(exec as unknown as ErpTransaction);
        } catch (err) {
          purchaseDocs = snapPurchaseDocs;
          purchaseLines = snapPurchaseLines;
          balances = snapBalances;
          stockLedger = snapStockLedger;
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
        input: {
          companyId: string;
          branchId: string;
          docType: string;
          date: string;
        },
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
        if (!p) throw new Error('Partner not found');
        return p;
      },
    ),
    getItemOrThrow: vi.fn(async (_tx: unknown, cId: string, itemId: string) => {
      const item = itemRows.find((r) => r.id === itemId && r.companyId === cId);
      if (!item) throw new Error('Item not found');
      return item;
    }),
    getCategoryAccounts: vi.fn(
      async (_tx: unknown, _cId: string, categoryId: string | null) => ({
        inventoryAccountId: categoryId === 'cat-stock' ? accInvId : null,
        cogsAccountId: categoryId === 'cat-stock' ? accCogsId : null,
        revenueAccountId: null,
      }),
    ),
    convertToBaseQty: vi.fn(
      async (
        _tx: unknown,
        input: {
          itemId: string;
          uomId?: string;
          qty: string | number;
          unitCost?: string | number;
        },
      ) => {
        const item = itemRows.find((r) => r.id === input.itemId)!;
        const factor =
          input.uomId === uomBoxId && item.baseUomId === uomPcsId ? '12' : '1';
        const baseQty = roundQty(toDecimal(input.qty).mul(factor));
        const baseUnitCost =
          input.unitCost !== undefined
            ? roundMoney(toDecimal(input.unitCost).div(factor))
            : undefined;
        return {
          baseUomId: item.baseUomId,
          baseQty,
          baseUnitCost,
          conversionFactor: factor,
        };
      },
    ),
  } as unknown as MasterDataService;

  const warehousesService = {
    getWarehouseOrThrow: vi.fn(
      async (_tx: unknown, cId: string, whId: string) => {
        const wh = warehouseRows.find(
          (r) => r.id === whId && r.companyId === cId,
        );
        if (!wh) throw new Error('Warehouse not found');
        return wh;
      },
    ),
  } as unknown as WarehousesService;

  const accountingConfigService = {
    getTaxRateOrThrow: vi.fn(
      async (_tx: unknown, _cId: string, taxId: string) => {
        if (taxId === vat15Id) {
          return {
            id: vat15Id,
            companyId,
            code: 'VAT15',
            rate: '15.000000',
            outputAccountId: null,
            inputAccountId: accVatInId,
            isActive: true,
          };
        }
        return {
          id: vat0Id,
          companyId,
          code: 'VAT0',
          rate: '0.000000',
          outputAccountId: null,
          inputAccountId: accVatInId,
          isActive: true,
        };
      },
    ),
    resolveExchangeRate: vi.fn(
      async (_tx: unknown, _cId: string, from: string, to: string) => {
        if (from === to) return '1.000000';
        if (from === 'USD' && to === 'SAR') return '3.750000';
        return '1.000000';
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

  const stockLedgerService = new StockLedgerService(
    mockDb,
    masterDataService,
    warehousesService,
    orgService,
    sequenceService,
    auditService,
    postingEngineService,
  );

  const purchasingService = new PurchasingService(
    mockDb,
    masterDataService,
    warehousesService,
    stockLedgerService,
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
    permissions: [
      'org:*:read',
      'accounting:*:*',
      'purchasing:order:read',
      'purchasing:order:approve',
      'purchasing:bill:*',
    ],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-finance',
  };

  const purchasingUserCtx: RequestContextData = {
    userId: purchasingUserId,
    email: 'purchasing@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: [branchRydId],
    roleIds: [rolePurchasingUserId],
    roles: ['PURCHASING_USER'],
    permissions: ['purchasing:*:*'],
    effectiveScope: 'BRANCH',
    dataScope: 'BRANCH',
    locale: 'en',
    correlationId: 'corr-purchasing',
  };

  const inventoryMgrCtx: RequestContextData = {
    userId: inventoryMgrUserId,
    email: 'inventory@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: [branchRydId],
    roleIds: [roleInventoryMgrId],
    roles: ['INVENTORY_MANAGER'],
    permissions: ['purchasing:receipt:*'],
    effectiveScope: 'BRANCH',
    dataScope: 'BRANCH',
    locale: 'en',
    correlationId: 'corr-inventory',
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
    permissions: ['sales:*:*', 'printing:document:render'],
    effectiveScope: 'BRANCH',
    dataScope: 'BRANCH',
    locale: 'en',
    correlationId: 'corr-jeddah',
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
    permissions: ['purchasing:bill:read', 'purchasing:bill:post'],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-accountant',
  };

  const runStockIssue = async (
    warehouseId: string,
    itemId: string,
    qty: string,
    postingDate = '2026-03-10',
  ) =>
    mockDb.transaction(async (tx) =>
      stockLedgerService.recordMovement(tx, {
        companyId,
        branchId: warehouseId === whJedId ? branchJedId : branchRydId,
        warehouseId,
        itemId,
        voucherType: 'STKA',
        voucherId: randomUUID(),
        voucherNumber: 'STKA-RYD-2026-00001',
        postingDate,
        qtyDelta: `-${qty}`,
        skipServiceItems: false,
        createdByUserId: adminUserId,
      }),
    );

  return {
    purchasingService,
    sequenceService,
    stockLedgerService,
    runStockIssue,
    adminCtx,
    financeCtx,
    purchasingUserCtx,
    inventoryMgrCtx,
    jeddahCtx,
    accountantCtx,
    ids: {
      companyId,
      branchRydId,
      branchJedId,
      whRydId,
      whJedId,
      custId,
      suppId,
      bothPartnerId,
      uomPcsId,
      uomBoxId,
      uomHrId,
      stockItemId,
      serviceItemId,
      vat15Id,
      vat0Id,
      accInvId,
      accVatInId,
      accApId,
      accGrniId,
      accFxGainId,
      accCogsId,
      accInvAdjId,
      accExpenseId,
      accFxLossId,
    },
    getState: () => ({
      purchaseDocs,
      purchaseLines,
      balances,
      stockLedger,
      jeEntries,
      jeLines,
      auditLogs,
    }),
  };
}

describe('PurchasingModule (F20)', () => {
  it('provisions the (branch, docType, fiscalYear) sequence via ensureSequence before nextValue, using the docDate year', async () => {
    const h = createPurchasingHarness();

    const draft = await h.purchasingService.createDocument(h.purchasingUserCtx, {
      docType: 'ORDER',
      partnerId: h.ids.suppId,
      docDate: '2027-02-01',
      dueDate: '2027-02-28',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(draft.status).toBe('DRAFT');

    const ensure = vi.mocked(h.sequenceService.ensureSequence);
    const next = vi.mocked(h.sequenceService.nextValue);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith(
      expect.anything(),
      {
        companyId: h.ids.companyId,
        branchId: h.ids.branchRydId,
        docType: 'PO',
        fiscalYear: 2027,
        prefix: 'PO',
        padding: 5,
      },
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(
      next.mock.invocationCallOrder[0] as number,
    );
  });

  it('exposes @RequireAnyPermission metadata (Forward Note 1) and parses empty/omitted action bodies via ZodValidationPipe', () => {
    const listAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      PurchasingController.prototype.listDocuments,
    );
    expect(listAnyPerms).toEqual([
      CORE_PERMISSIONS.purchasing.orderRead,
      CORE_PERMISSIONS.purchasing.receiptRead,
      CORE_PERMISSIONS.purchasing.billRead,
    ]);

    const approveAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      PurchasingController.prototype.approveDocument,
    );
    expect(approveAnyPerms).toEqual([
      CORE_PERMISSIONS.purchasing.orderApprove,
      CORE_PERMISSIONS.purchasing.receiptPost,
      CORE_PERMISSIONS.purchasing.billApprove,
    ]);

    const postAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      PurchasingController.prototype.postDocument,
    );
    expect(postAnyPerms).toEqual([
      CORE_PERMISSIONS.purchasing.orderCreate,
      CORE_PERMISSIONS.purchasing.receiptPost,
      CORE_PERMISSIONS.purchasing.billPost,
    ]);

    const reverseAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      PurchasingController.prototype.reverseDocument,
    );
    expect(reverseAnyPerms).toEqual([
      CORE_PERMISSIONS.purchasing.orderCreate,
      CORE_PERMISSIONS.purchasing.receiptPost,
      CORE_PERMISSIONS.purchasing.billReverse,
    ]);

    const commentPipe = new ZodValidationPipe(workflowCommentBodySchema);
    const postPipe = new ZodValidationPipe(postPurchaseDocumentSchema);
    const reversePipe = new ZodValidationPipe(reversePurchaseDocumentSchema);
    const bodyMeta = { type: 'body' as const };

    expect(commentPipe.transform(undefined, bodyMeta)).toEqual({});
    expect(commentPipe.transform({}, bodyMeta)).toEqual({});
    expect(commentPipe.transform({ comment: 'Approved' }, bodyMeta)).toEqual({
      comment: 'Approved',
    });
    expect(postPipe.transform(undefined, bodyMeta)).toEqual({});
    expect(reversePipe.transform(undefined, bodyMeta)).toEqual({});

    const createPipe = new ZodValidationPipe(createPurchaseDocumentBodySchema);
    expect(() =>
      createPipe.transform(
        {
          docType: 'BILL',
          partnerId: '66666666-6666-4666-8666-666666666602',
          docDate: '2026-03-10',
          dueDate: '2026-03-01',
          lines: [
            {
              itemId: '88888888-8888-4888-8888-888888888801',
              uomId: '77777777-7777-4777-8777-777777777701',
              qty: '1',
              unitPrice: '100',
            },
          ],
        },
        bodyMeta,
      ),
    ).toThrow(BadRequestException);

    expect(() =>
      createPipe.transform(
        {
          docType: 'BILL',
          partnerId: '66666666-6666-4666-8666-666666666602',
          docDate: '2026-03-10',
          lines: [],
        },
        bodyMeta,
      ),
    ).toThrow(BadRequestException);
  });

  it('enforces high-value ORDER (>= 5000) FINANCE_MANAGER workflow and idempotent approveDocument on low-value ORDER', async () => {
    const h = createPurchasingHarness();

    const highPo = await h.purchasingService.createDocument(
      h.purchasingUserCtx,
      {
        docType: 'ORDER',
        partnerId: h.ids.suppId,
        docDate: '2026-03-01',
        dueDate: '2026-03-31',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '2',
            unitPrice: '3000',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    expect(highPo.docNumber).toBe('PO-RYD-2026-00001');
    expect(highPo.grandTotal).toBe('6000.0000');

    // DRAFT high-value PO cannot be approved directly
    await expect(
      h.purchasingService.approveDocument(h.financeCtx, highPo.id, {}),
    ).rejects.toThrow(ConflictException);

    const submitted = await h.purchasingService.submitDocument(
      h.purchasingUserCtx,
      highPo.id,
      {},
    );
    expect(submitted.status).toBe('PENDING_APPROVAL');

    // jeddahCtx (SALES_USER) rejected 403
    await expect(
      h.purchasingService.approveDocument(h.jeddahCtx, highPo.id, {}),
    ).rejects.toThrow(ForbiddenException);

    // FINANCE_MANAGER rejects with comment -> returns to DRAFT & logs comment
    const rejected = await h.purchasingService.rejectDocument(
      h.financeCtx,
      highPo.id,
      { comment: 'Need vendor quote' },
    );
    expect(rejected.status).toBe('DRAFT');
    const rejectAudit = h
      .getState()
      .auditLogs.find(
        (a) => a.entityId === highPo.id && a.action === 'REJECT',
      );
    expect(
      (rejectAudit?.afterData as Record<string, unknown>)?.comment,
    ).toBe('Need vendor quote');

    // Re-submit & FINANCE_MANAGER approves -> POSTED
    await h.purchasingService.submitDocument(h.purchasingUserCtx, highPo.id, {});
    const approved = await h.purchasingService.approveDocument(
      h.financeCtx,
      highPo.id,
      { comment: 'Approved by Finance' },
    );
    expect(approved.status).toBe('APPROVED');

    const postedPo = await h.purchasingService.postDocument(
      h.purchasingUserCtx,
      highPo.id,
      {},
    );
    expect(postedPo.status).toBe('POSTED');
    expect(postedPo.journalEntryId).toBeNull();
    expect(h.getState().stockLedger).toHaveLength(0);

    // POSTED / REVERSED -> approve must reject 409
    await expect(
      h.purchasingService.approveDocument(h.financeCtx, highPo.id, {}),
    ).rejects.toThrow(ConflictException);

    // Low-value PO (< 5000) auto-approves on submit, and approveDocument is idempotent
    const lowPo = await h.purchasingService.createDocument(
      h.purchasingUserCtx,
      {
        docType: 'ORDER',
        partnerId: h.ids.suppId,
        docDate: '2026-03-02',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '10',
            unitPrice: '150',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    const submittedLow = await h.purchasingService.submitDocument(
      h.purchasingUserCtx,
      lowPo.id,
      {},
    );
    expect(submittedLow.status).toBe('APPROVED');
    expect(submittedLow.currentWorkflowStep).toBe(0);

    const idempotentApproved = await h.purchasingService.approveDocument(
      h.financeCtx,
      lowPo.id,
      {},
    );
    expect(idempotentApproved.status).toBe('APPROVED');
    expect(
      'lines' in idempotentApproved ? idempotentApproved.lines : [],
    ).toHaveLength(1);
  });

  it('posts RECEIPT (GRN) with Stock IN, two-receipt MWA, BOX->PCS UoM conversion, discount net-of-VAT, and Dr Inventory / Cr GRNI GL', async () => {
    const h = createPurchasingHarness();

    // Missing warehouseId on RECEIPT create -> 400
    await expect(
      h.purchasingService.createDocument(h.adminCtx, {
        docType: 'RECEIPT',
        partnerId: h.ids.suppId,
        docDate: '2026-03-03',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '10',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    // GRN #1: 10 PCS @ 100.0000
    const grn1 = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-03',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '50',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(grn1.docNumber).toBe('GRN-RYD-2026-00001');

    // Clearing warehouseId on RECEIPT update -> 422
    await expect(
      h.purchasingService.updateDocument(h.adminCtx, grn1.id, {
        warehouseId: null,
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    await h.purchasingService.submitDocument(h.adminCtx, grn1.id, {});
    const postedGrn1 = await h.purchasingService.postDocument(
      h.adminCtx,
      grn1.id,
      {},
    );
    expect(postedGrn1.status).toBe('POSTED');
    expect(postedGrn1.journalEntryId).toBeTruthy();

    // Only STOCK item recorded in stock ledger (SERVICE skipped)
    expect(h.getState().stockLedger).toHaveLength(1);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('10.000000');
    expect(h.getState().balances[0]!.avgUnitCost).toBe('100.0000');
    expect(h.getState().balances[0]!.totalValue).toBe('1000.0000');

    const je1 = h
      .getState()
      .jeEntries.find((e) => e.id === postedGrn1.journalEntryId);
    expect(je1?.totalDebit).toBe('1000.0000');
    expect(je1?.totalCredit).toBe('1000.0000');
    const je1Lines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedGrn1.journalEntryId);
    expect(
      je1Lines.find((l) => l.accountId === h.ids.accInvId)?.baseDebit,
    ).toBe('1000.0000');
    expect(
      je1Lines.find((l) => l.accountId === h.ids.accGrniId)?.baseCredit,
    ).toBe('1000.0000');

    // GRN #2: 10 PCS @ 120.0000 -> MWA = 20 @ 110.0000 = 2200.0000
    const grn2 = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-04',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '120',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, grn2.id, {});
    await h.purchasingService.postDocument(h.adminCtx, grn2.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('20.000000');
    expect(h.getState().balances[0]!.avgUnitCost).toBe('110.0000');
    expect(h.getState().balances[0]!.totalValue).toBe('2200.0000');

    // UoM BOX -> PCS conversion in Jeddah warehouse: 2 BOX @ 1200 (with VAT15 & no discount) -> 24 PCS @ 100.0000
    const grnBox = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      branchId: h.ids.branchJedId,
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whJedId,
      docDate: '2026-03-05',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomBoxId,
          qty: '2',
          unitPrice: '1200',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    expect(grnBox.lines[0]!.qty).toBe('2.000000');
    expect(grnBox.lines[0]!.baseQty).toBe('24.000000');

    await h.purchasingService.submitDocument(h.adminCtx, grnBox.id, {});
    await h.purchasingService.postDocument(h.adminCtx, grnBox.id, {});
    const jedBal = h
      .getState()
      .balances.find((b) => b.warehouseId === h.ids.whJedId)!;
    expect(jedBal.qtyOnHand).toBe('24.000000');
    expect(jedBal.avgUnitCost).toBe('100.0000');
    expect(jedBal.totalValue).toBe('2400.0000');
  });

  it('posts BILL matched to RECEIPT clearing 2120 GRNI without duplicating stock, and rejects 409 if linked RECEIPT was reversed', async () => {
    const h = createPurchasingHarness();

    const grn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-06',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '150',
          discountAmount: '0.0000',
        },
      ],
    });

    // Cannot create BILL against DRAFT RECEIPT -> 409
    await expect(
      h.purchasingService.createDocument(h.adminCtx, {
        docType: 'BILL',
        sourceDocumentId: grn.id,
        partnerId: h.ids.suppId,
        docDate: '2026-03-06',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '10',
            unitPrice: '150',
            discountAmount: '0.0000',
            taxId: h.ids.vat15Id,
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);

    await h.purchasingService.submitDocument(h.adminCtx, grn.id, {});
    await h.purchasingService.postDocument(h.adminCtx, grn.id, {});
    expect(h.getState().stockLedger).toHaveLength(1);

    // BILL matched to POSTED RECEIPT (even if warehouseId supplied, must NOT touch stock)
    const bill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      sourceDocumentId: grn.id,
      supplierInvoiceNo: 'SUP-INV-2026-0099',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-07',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '150',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    expect(bill.docNumber).toBe('BILL-RYD-2026-00001');
    expect(bill.supplierInvoiceNo).toBe('SUP-INV-2026-0099');
    expect(bill.subtotal).toBe('1500.0000');
    expect(bill.taxTotal).toBe('225.0000');
    expect(bill.grandTotal).toBe('1725.0000');

    // Search by supplierInvoiceNo works
    const foundByInvNo = await h.purchasingService.listDocuments(h.adminCtx, {
      page: 1,
      pageSize: 20,
      search: 'SUP-INV-2026',
    });
    expect(foundByInvNo.items.map((d) => d.id)).toEqual([bill.id]);

    await h.purchasingService.submitDocument(h.adminCtx, bill.id, {});
    await h.purchasingService.approveDocument(h.adminCtx, bill.id, {});
    const postedBill = await h.purchasingService.postDocument(
      h.adminCtx,
      bill.id,
      {},
    );
    expect(postedBill.status).toBe('POSTED');
    expect(h.getState().stockLedger).toHaveLength(1);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('10.000000');

    const billJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedBill.journalEntryId);
    expect(
      billJeLines.find((l) => l.accountId === h.ids.accGrniId)?.baseDebit,
    ).toBe('1500.0000');
    expect(
      billJeLines.find((l) => l.accountId === h.ids.accVatInId)?.baseDebit,
    ).toBe('225.0000');
    const apLine = billJeLines.find((l) => l.accountId === h.ids.accApId);
    expect(apLine?.baseCredit).toBe('1725.0000');
    expect(apLine?.partnerId).toBe(h.ids.suppId);

    // Post-time 409 rejection if linked RECEIPT was subsequently reversed
    const grnB = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whJedId,
      docDate: '2026-03-08',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '4',
          unitPrice: '150',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, grnB.id, {});
    await h.purchasingService.postDocument(h.adminCtx, grnB.id, {});

    const billB = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      sourceDocumentId: grnB.id,
      partnerId: h.ids.suppId,
      docDate: '2026-03-08',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '4',
          unitPrice: '150',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, billB.id, {});
    await h.purchasingService.reverseDocument(h.adminCtx, grnB.id, {
      reason: 'Cancelled GRN',
    });

    await expect(
      h.purchasingService.postDocument(h.adminCtx, billB.id, {}),
    ).rejects.toThrow(ConflictException);
    const unchangedBillB = await h.purchasingService.getDocumentById(
      h.adminCtx,
      billB.id,
    );
    expect(unchangedBillB.status).toBe('APPROVED');
    expect(unchangedBillB.journalEntryId).toBeNull();
  });

  it('posts direct SERVICE BILL to 5210 Expense with zero stock entries and rolls back cleanly on closed fiscal period', async () => {
    const h = createPurchasingHarness();

    const svcBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      docDate: '2026-03-10',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '2',
          unitPrice: '400',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, svcBill.id, {});
    const postedSvc = await h.purchasingService.postDocument(
      h.adminCtx,
      svcBill.id,
      {},
    );
    expect(postedSvc.status).toBe('POSTED');
    expect(postedSvc.grandTotal).toBe('920.0000');
    expect(h.getState().stockLedger).toHaveLength(0);

    const jeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedSvc.journalEntryId);
    expect(
      jeLines.find((l) => l.accountId === h.ids.accExpenseId)?.baseDebit,
    ).toBe('800.0000');
    expect(
      jeLines.find((l) => l.accountId === h.ids.accVatInId)?.baseDebit,
    ).toBe('120.0000');
    expect(
      jeLines.find((l) => l.accountId === h.ids.accApId)?.baseCredit,
    ).toBe('920.0000');

    // Closed fiscal period rolls back cleanly
    const closedH = createPurchasingHarness({ fiscalPeriodOpen: false });
    const billClosed = await closedH.purchasingService.createDocument(
      closedH.adminCtx,
      {
        docType: 'BILL',
        partnerId: closedH.ids.suppId,
        docDate: '2020-05-10',
        customData: {},
        lines: [
          {
            itemId: closedH.ids.serviceItemId,
            uomId: closedH.ids.uomHrId,
            qty: '1',
            unitPrice: '500',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    await closedH.purchasingService.submitDocument(
      closedH.adminCtx,
      billClosed.id,
      {},
    );
    await expect(
      closedH.purchasingService.postDocument(
        closedH.adminCtx,
        billClosed.id,
        {},
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    const refreshed = await closedH.purchasingService.getDocumentById(
      closedH.adminCtx,
      billClosed.id,
    );
    expect(refreshed.status).toBe('APPROVED');
    expect(closedH.getState().jeEntries).toHaveLength(0);
  });

  it('handles multi-currency FX RECEIPT (USD @ 3.75), FX BILL, and 6dp FX rounding drift reconciliation via FX_LOSS/FX_GAIN', async () => {
    const h = createPurchasingHarness();

    const fxGrn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-12',
      currencyCode: 'USD',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(fxGrn.exchangeRate).toBe('3.750000');
    await h.purchasingService.submitDocument(h.adminCtx, fxGrn.id, {});
    const postedFxGrn = await h.purchasingService.postDocument(
      h.adminCtx,
      fxGrn.id,
      {},
    );

    expect(h.getState().balances[0]!.qtyOnHand).toBe('10.000000');
    expect(h.getState().balances[0]!.avgUnitCost).toBe('375.0000');
    expect(h.getState().balances[0]!.totalValue).toBe('3750.0000');
    const grnJe = h
      .getState()
      .jeEntries.find((e) => e.id === postedFxGrn.journalEntryId);
    expect(grnJe?.totalDebit).toBe('3750.0000');
    expect(grnJe?.totalCredit).toBe('3750.0000');

    // Direct FX USD BILL @ 3.750000 without VAT
    const fxBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      docDate: '2026-03-12',
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, fxBill.id, {});
    const postedFxBill = await h.purchasingService.postDocument(
      h.adminCtx,
      fxBill.id,
      {},
    );
    const fxBillJe = h
      .getState()
      .jeEntries.find((e) => e.id === postedFxBill.journalEntryId);
    expect(fxBillJe?.totalDebit).toBe('375.0000');
    expect(fxBillJe?.totalCredit).toBe('375.0000');

    // 6dp FX rate rounding drift (USD 2.0000 + VAT15 @ 3.751234)
    const fxBill6dp = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      docDate: '2026-03-13',
      currencyCode: 'USD',
      exchangeRate: '3.751234',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '2.0000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, fxBill6dp.id, {});
    const posted6dp = await h.purchasingService.postDocument(
      h.adminCtx,
      fxBill6dp.id,
      {},
    );
    const je6dp = h
      .getState()
      .jeEntries.find((e) => e.id === posted6dp.journalEntryId);
    expect(je6dp?.status).toBe('POSTED');
    expect(je6dp?.totalDebit).toBe(je6dp?.totalCredit);
    expect(je6dp?.totalDebit).toBe('8.6279');
  });

  it('posts DEBIT_NOTE inverse GL and optional stocked return with stock ledger deduction', async () => {
    const h = createPurchasingHarness();

    const directBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-15',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '5',
          unitPrice: '200',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });

    // Cannot create DEBIT_NOTE from DRAFT BILL -> 409
    await expect(
      h.purchasingService.createDocument(h.adminCtx, {
        docType: 'DEBIT_NOTE',
        sourceDocumentId: directBill.id,
        partnerId: h.ids.suppId,
        docDate: '2026-03-16',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '1',
            unitPrice: '200',
            discountAmount: '0.0000',
            taxId: h.ids.vat15Id,
          },
        ],
      }),
    ).rejects.toThrow(ConflictException);

    await h.purchasingService.submitDocument(h.adminCtx, directBill.id, {});
    await h.purchasingService.postDocument(h.adminCtx, directBill.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('5.000000');

    // Financial DEBIT_NOTE (no warehouseId) -> Dr 2110 AP / Cr 5110 COGS/Expense + Cr 1140 VAT Input
    const finBdn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'DEBIT_NOTE',
      sourceDocumentId: directBill.id,
      partnerId: h.ids.suppId,
      docDate: '2026-03-16',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '200',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    expect(finBdn.docNumber).toBe('BDN-RYD-2026-00001');
    await h.purchasingService.submitDocument(h.adminCtx, finBdn.id, {});
    const postedFinBdn = await h.purchasingService.postDocument(
      h.adminCtx,
      finBdn.id,
      {},
    );
    const finBdnLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedFinBdn.journalEntryId);
    expect(
      finBdnLines.find((l) => l.accountId === h.ids.accApId)?.baseDebit,
    ).toBe('230.0000');
    expect(
      finBdnLines.find((l) => l.accountId === h.ids.accExpenseId)?.baseCredit,
    ).toBe('200.0000');
    expect(
      finBdnLines.find((l) => l.accountId === h.ids.accVatInId)?.baseCredit,
    ).toBe('30.0000');

    // Stocked return DEBIT_NOTE (with warehouseId) -> deducts 2 PCS, Cr 1130 Inventory
    const stockBdn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'DEBIT_NOTE',
      sourceDocumentId: directBill.id,
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-17',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '2',
          unitPrice: '200',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, stockBdn.id, {});
    const postedStockBdn = await h.purchasingService.postDocument(
      h.adminCtx,
      stockBdn.id,
      {},
    );
    expect(h.getState().balances[0]!.qtyOnHand).toBe('3.000000');
    const stockBdnLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedStockBdn.journalEntryId);
    expect(
      stockBdnLines.find((l) => l.accountId === h.ids.accApId)?.baseDebit,
    ).toBe('460.0000');
    expect(
      stockBdnLines.find((l) => l.accountId === h.ids.accInvId)?.baseCredit,
    ).toBe('400.0000');
    expect(
      stockBdnLines.find((l) => l.accountId === h.ids.accVatInId)?.baseCredit,
    ).toBe('60.0000');
  });

  it('reverses BILL and GRN atomically, rejects GRN reversal 422 on negative stock, and blocks double/paid reversal & DRAFT->POST/PATCH->POST', async () => {
    const h = createPurchasingHarness();

    // 1. Service BILL lifecycle guards & reversal
    const bill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      docDate: '2026-03-18',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '300',
          discountAmount: '0.0000',
        },
      ],
    });

    // DRAFT -> POST blocked 409
    await expect(
      h.purchasingService.postDocument(h.adminCtx, bill.id, {}),
    ).rejects.toThrow(ConflictException);

    await h.purchasingService.submitDocument(h.adminCtx, bill.id, {});
    await h.purchasingService.postDocument(h.adminCtx, bill.id, {});

    // PATCH after POST blocked 409
    await expect(
      h.purchasingService.updateDocument(h.adminCtx, bill.id, {
        notes: 'Illegal edit',
      }),
    ).rejects.toThrow(ConflictException);

    // Reverse BILL -> status REVERSED + JE REVERSED
    const revBill = await h.purchasingService.reverseDocument(
      h.adminCtx,
      bill.id,
      { reason: 'Duplicate bill' },
    );
    expect(revBill.status).toBe('REVERSED');
    const billJe = h
      .getState()
      .jeEntries.find((e) => e.id === bill.journalEntryId || e.sourceDocId === bill.id);
    expect(billJe?.status).toBe('REVERSED');

    // Double reversal blocked 409
    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, bill.id, {}),
    ).rejects.toThrow(ConflictException);

    // 2. paidAmount > 0 reversal blocked 409
    const paidBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.suppId,
      docDate: '2026-03-18',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '500',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, paidBill.id, {});
    await h.purchasingService.postDocument(h.adminCtx, paidBill.id, {});
    h.getState().purchaseDocs.find((d) => d.id === paidBill.id)!.paidAmount =
      '100.0000';
    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, paidBill.id, {}),
    ).rejects.toThrow(ConflictException);

    // 3. GRN clean reversal restores stock to 0
    const grnClean = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whJedId,
      docDate: '2026-03-19',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '5',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, grnClean.id, {});
    await h.purchasingService.postDocument(h.adminCtx, grnClean.id, {});
    await h.purchasingService.reverseDocument(h.adminCtx, grnClean.id, {
      reason: 'Wrong warehouse',
    });
    const jedBal = h
      .getState()
      .balances.find((b) => b.warehouseId === h.ids.whJedId)!;
    expect(jedBal.qtyOnHand).toBe('0.000000');

    // 4. GRN reversal 422 + atomic rollback when subsequent stock issue leaves insufficient stock
    const grnUsed = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-20',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '5',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, grnUsed.id, {});
    const postedGrnUsed = await h.purchasingService.postDocument(
      h.adminCtx,
      grnUsed.id,
      {},
    );
    await h.runStockIssue(h.ids.whRydId, h.ids.stockItemId, '4', '2026-03-20');

    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, grnUsed.id, {}),
    ).rejects.toThrow(ConflictException); // R2 M2: stock ledger now answers 409 (was 422)

    // Atomic rollback: GRN still POSTED, JE still POSTED, qtyOnHand still 1.000000
    const grnAfterFail = await h.purchasingService.getDocumentById(
      h.adminCtx,
      grnUsed.id,
    );
    expect(grnAfterFail.status).toBe('POSTED');
    const grnJeAfterFail = h
      .getState()
      .jeEntries.find((e) => e.id === postedGrnUsed.journalEntryId);
    expect(grnJeAfterFail?.status).toBe('POSTED');
    const rydBal = h
      .getState()
      .balances.find((b) => b.warehouseId === h.ids.whRydId)!;
    expect(rydBal.qtyOnHand).toBe('1.000000');
  });

  it('enforces partnerType, required custom fields with allowUnknownKeys, per-docType RBAC, and BRANCH/OWN scope isolation', async () => {
    const h = createPurchasingHarness();

    // CUSTOMER-only partner rejected 422
    await expect(
      h.purchasingService.createDocument(h.adminCtx, {
        docType: 'BILL',
        partnerId: h.ids.custId,
        docDate: '2026-03-21',
        customData: {},
        lines: [
          {
            itemId: h.ids.serviceItemId,
            uomId: h.ids.uomHrId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // BOTH partner accepted
    const bothBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      partnerId: h.ids.bothPartnerId,
      docDate: '2026-03-21',
      customData: { projectRef: 'PRJ-P2P' },
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(bothBill.customData).toEqual({ projectRef: 'PRJ-P2P' });

    // Required active purchase_document custom field enforced while allowUnknownKeys permits extra keys
    const hReq = createPurchasingHarness({ withRequiredCustomField: true });
    await expect(
      hReq.purchasingService.createDocument(hReq.adminCtx, {
        docType: 'BILL',
        partnerId: hReq.ids.suppId,
        docDate: '2026-03-21',
        customData: { projectRef: 'PRJ-1' },
        lines: [
          {
            itemId: hReq.ids.serviceItemId,
            uomId: hReq.ids.uomHrId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    const validCfBill = await hReq.purchasingService.createDocument(
      hReq.adminCtx,
      {
        docType: 'BILL',
        partnerId: hReq.ids.suppId,
        docDate: '2026-03-21',
        customData: { cost_center: 'CC_OPS', projectRef: 'PRJ-1' },
        lines: [
          {
            itemId: hReq.ids.serviceItemId,
            uomId: hReq.ids.uomHrId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    expect(validCfBill.customData).toEqual({
      cost_center: 'CC_OPS',
      projectRef: 'PRJ-1',
    });

    // Per-docType RBAC checks
    // 1. INVENTORY_MANAGER can create RECEIPT, blocked 403 on BILL & ORDER
    const mgrGrn = await h.purchasingService.createDocument(h.inventoryMgrCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-22',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(mgrGrn.docType).toBe('RECEIPT');

    await expect(
      h.purchasingService.createDocument(h.inventoryMgrCtx, {
        docType: 'BILL',
        partnerId: h.ids.suppId,
        docDate: '2026-03-22',
        customData: {},
        lines: [
          {
            itemId: h.ids.serviceItemId,
            uomId: h.ids.uomHrId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2. ACCOUNTANT can read BILL, blocked 403 on create BILL, approve BILL, or read RECEIPT
    await expect(
      h.purchasingService.getDocumentById(h.accountantCtx, bothBill.id),
    ).resolves.toMatchObject({ id: bothBill.id });
    await expect(
      h.purchasingService.getDocumentById(h.accountantCtx, mgrGrn.id),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      h.purchasingService.createDocument(h.accountantCtx, {
        docType: 'BILL',
        partnerId: h.ids.suppId,
        docDate: '2026-03-22',
        customData: {},
        lines: [
          {
            itemId: h.ids.serviceItemId,
            uomId: h.ids.uomHrId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    // 3. FINANCE_MANAGER blocked 403 on ORDER create & RECEIPT read
    await expect(
      h.purchasingService.createDocument(h.financeCtx, {
        docType: 'ORDER',
        partnerId: h.ids.suppId,
        docDate: '2026-03-22',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      h.purchasingService.getDocumentById(h.financeCtx, mgrGrn.id),
    ).rejects.toThrow(ForbiddenException);

    // 4. BRANCH scoped fallback when activeBranchId is null
    const branchNoActiveCtx: RequestContextData = {
      ...h.purchasingUserCtx,
      activeBranchId: null,
      branchId: null,
      allowedBranchIds: [h.ids.branchJedId],
    };
    const jedOrder = await h.purchasingService.createDocument(
      branchNoActiveCtx,
      {
        docType: 'ORDER',
        partnerId: h.ids.bothPartnerId,
        docDate: '2026-03-23',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    expect(jedOrder.branchId).toBe(h.ids.branchJedId);

    // RYD purchasing user cannot read JED order
    await expect(
      h.purchasingService.getDocumentById(h.purchasingUserCtx, jedOrder.id),
    ).rejects.toThrow(ForbiddenException);

    // OWN scope isolation
    const ownCtx: RequestContextData = {
      ...h.purchasingUserCtx,
      userId: '44444444-4444-4444-8444-444444444499',
      effectiveScope: 'OWN',
      dataScope: 'OWN',
    };
    const ownOrder = await h.purchasingService.createDocument(ownCtx, {
      docType: 'ORDER',
      branchId: h.ids.branchRydId,
      partnerId: h.ids.suppId,
      docDate: '2026-03-24',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0.0000',
        },
      ],
    });
    const ownList = await h.purchasingService.listDocuments(ownCtx, {
      page: 1,
      pageSize: 25,
    });
    expect(ownList.items.map((d) => d.id)).toEqual([ownOrder.id]);
    await expect(
      h.purchasingService.getDocumentById(ownCtx, bothBill.id),
    ).rejects.toThrow(ForbiddenException);
  });

  it('routes SERVICE lines to 5210 Expense and only STOCK lines to 2120 GRNI on mixed STOCK + SERVICE RECEIPT matched to BILL', async () => {
    const h = createPurchasingHarness();

    const mixedGrn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-25',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '5',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, mixedGrn.id, {});
    const postedGrn = await h.purchasingService.postDocument(
      h.adminCtx,
      mixedGrn.id,
      {},
    );

    const grnJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedGrn.journalEntryId);
    const grnGrniCredit = grnJeLines
      .filter((l) => l.accountId === h.ids.accGrniId)
      .reduce((acc, l) => addMoney(acc, String(l.baseCredit ?? '0')), '0.0000');
    expect(grnGrniCredit).toBe('1000.0000');

    const matchedBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      sourceDocumentId: postedGrn.id,
      supplierInvoiceNo: 'SUP-MIXED-001',
      partnerId: h.ids.suppId,
      docDate: '2026-03-25',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '5',
          unitPrice: '100.0000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, matchedBill.id, {});
    const postedBill = await h.purchasingService.postDocument(
      h.adminCtx,
      matchedBill.id,
      {},
    );

    const billJe = h
      .getState()
      .jeEntries.find((e) => e.id === postedBill.journalEntryId);
    expect(billJe?.totalDebit).toBe(billJe?.totalCredit);
    expect(billJe?.totalDebit).toBe('1725.0000');

    const billJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedBill.journalEntryId);
    const billGrniDebit = billJeLines
      .filter((l) => l.accountId === h.ids.accGrniId)
      .reduce((acc, l) => addMoney(acc, String(l.baseDebit ?? '0')), '0.0000');
    const billExpenseDebit = billJeLines
      .filter((l) => l.accountId === h.ids.accExpenseId)
      .reduce((acc, l) => addMoney(acc, String(l.baseDebit ?? '0')), '0.0000');
    const billVatDebit = billJeLines
      .filter((l) => l.accountId === h.ids.accVatInId)
      .reduce((acc, l) => addMoney(acc, String(l.baseDebit ?? '0')), '0.0000');
    const billApCredit = billJeLines
      .filter((l) => l.accountId === h.ids.accApId)
      .reduce((acc, l) => addMoney(acc, String(l.baseCredit ?? '0')), '0.0000');

    expect(billGrniDebit).toBe('1000.0000');
    expect(billExpenseDebit).toBe('500.0000');
    expect(billVatDebit).toBe('225.0000');
    expect(billApCredit).toBe('1725.0000');
    expect(subMoney(grnGrniCredit, billGrniDebit)).toBe('0.0000');
  });

  it('clears 2120 GRNI to 0.0000 across single-line and multi-line 6dp FX RECEIPT matched to BILL without base-currency drift', async () => {
    const h = createPurchasingHarness();

    // Multi-line 6dp FX RECEIPT: 2 STOCK lines of 1 * 10.0000 USD @ 1.234567 -> 12.3457 * 2 = 24.6914 SAR
    const multiFxGrn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-26',
      currencyCode: 'USD',
      exchangeRate: '1.234567',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, multiFxGrn.id, {});
    const postedMultiGrn = await h.purchasingService.postDocument(
      h.adminCtx,
      multiFxGrn.id,
      {},
    );

    const grnJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedMultiGrn.journalEntryId);
    const multiGrnGrniCredit = grnJeLines
      .filter((l) => l.accountId === h.ids.accGrniId)
      .reduce((acc, l) => addMoney(acc, String(l.baseCredit ?? '0')), '0.0000');
    expect(multiGrnGrniCredit).toBe('24.6914');

    const multiFxBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      sourceDocumentId: postedMultiGrn.id,
      supplierInvoiceNo: 'SUP-FX-MULTI-001',
      partnerId: h.ids.suppId,
      docDate: '2026-03-26',
      currencyCode: 'USD',
      exchangeRate: '1.234567',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, multiFxBill.id, {});
    const postedMultiBill = await h.purchasingService.postDocument(
      h.adminCtx,
      multiFxBill.id,
      {},
    );

    const multiBillJe = h
      .getState()
      .jeEntries.find((e) => e.id === postedMultiBill.journalEntryId);
    expect(multiBillJe?.status).toBe('POSTED');
    expect(multiBillJe?.totalDebit).toBe(multiBillJe?.totalCredit);

    const multiBillJeLines = h
      .getState()
      .jeLines.filter(
        (l) => l.journalEntryId === postedMultiBill.journalEntryId,
      );
    const multiBillGrniDebit = multiBillJeLines
      .filter((l) => l.accountId === h.ids.accGrniId)
      .reduce((acc, l) => addMoney(acc, String(l.baseDebit ?? '0')), '0.0000');
    expect(multiBillGrniDebit).toBe('24.6914');
    expect(subMoney(multiGrnGrniCredit, multiBillGrniDebit)).toBe('0.0000');

    // Single-line 6dp FX RECEIPT + BILL also nets 2120 GRNI to 0.0000
    const singleFxGrn = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'RECEIPT',
      partnerId: h.ids.suppId,
      warehouseId: h.ids.whJedId,
      docDate: '2026-03-27',
      currencyCode: 'USD',
      exchangeRate: '1.234567',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, singleFxGrn.id, {});
    const postedSingleGrn = await h.purchasingService.postDocument(
      h.adminCtx,
      singleFxGrn.id,
      {},
    );

    const singleFxBill = await h.purchasingService.createDocument(h.adminCtx, {
      docType: 'BILL',
      sourceDocumentId: postedSingleGrn.id,
      supplierInvoiceNo: 'SUP-FX-SINGLE-001',
      partnerId: h.ids.suppId,
      docDate: '2026-03-27',
      currencyCode: 'USD',
      exchangeRate: '1.234567',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '10.0000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.purchasingService.submitDocument(h.adminCtx, singleFxBill.id, {});
    const postedSingleBill = await h.purchasingService.postDocument(
      h.adminCtx,
      singleFxBill.id,
      {},
    );

    const singleGrnGrniCredit = h
      .getState()
      .jeLines.filter(
        (l) =>
          l.journalEntryId === postedSingleGrn.journalEntryId &&
          l.accountId === h.ids.accGrniId,
      )
      .reduce((acc, l) => addMoney(acc, String(l.baseCredit ?? '0')), '0.0000');
    const singleBillGrniDebit = h
      .getState()
      .jeLines.filter(
        (l) =>
          l.journalEntryId === postedSingleBill.journalEntryId &&
          l.accountId === h.ids.accGrniId,
      )
      .reduce((acc, l) => addMoney(acc, String(l.baseDebit ?? '0')), '0.0000');
    expect(singleGrnGrniCredit).toBe('12.3457');
    expect(singleBillGrniDebit).toBe('12.3457');
    expect(subMoney(singleGrnGrniCredit, singleBillGrniDebit)).toBe('0.0000');
  });
});

describe('PurchasingModule tier-5 hardening (R2: B1/M4/M5/M8/m2/m3)', () => {
  type Harness = ReturnType<typeof createPurchasingHarness>;
  interface TestLine {
    itemId: string;
    uomId: string;
    qty: string;
    unitPrice: string;
    discountAmount: string;
    taxId?: string;
  }

  const stockLine = (h: Harness, qty: string, unitPrice: string) => ({
    itemId: h.ids.stockItemId,
    uomId: h.ids.uomPcsId,
    qty,
    unitPrice,
    discountAmount: '0.0000',
    taxId: h.ids.vat15Id,
  });
  const svcLine = (h: Harness, qty: string, unitPrice: string) => ({
    itemId: h.ids.serviceItemId,
    uomId: h.ids.uomHrId,
    qty,
    unitPrice,
    discountAmount: '0.0000',
    taxId: h.ids.vat15Id,
  });
  const mkDoc = (
    h: Harness,
    docType: 'ORDER' | 'RECEIPT' | 'BILL' | 'DEBIT_NOTE',
    lines: TestLine[],
    extra: Record<string, unknown> = {},
  ) =>
    h.purchasingService.createDocument(h.adminCtx, {
      docType,
      partnerId: h.ids.suppId,
      docDate: '2026-05-01',
      customData: {},
      lines,
      ...extra,
    } as Parameters<Harness['purchasingService']['createDocument']>[1]);
  const submit = (h: Harness, id: string) =>
    h.purchasingService.submitDocument(h.adminCtx, id, {});
  const postDoc = async (h: Harness, id: string) => {
    await submit(h, id);
    return h.purchasingService.postDocument(h.adminCtx, id, {});
  };
  const stored = (h: Harness, id: string) =>
    h.getState().purchaseDocs.find((d) => d.id === id)!;
  const mkPostedOrder = async (h: Harness, qty: string) => {
    // small ORDER (< approval threshold) so admin can post directly
    const order = await mkDoc(h, 'ORDER', [stockLine(h, qty, '10')], {
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, order.id);
    return order;
  };

  it('B1: base-currency documents are forced to rate 1 and any other rate is rejected 422 on create and PATCH; foreign rates are kept', async () => {
    const h = createPurchasingHarness();
    await expect(
      mkDoc(h, 'BILL', [stockLine(h, '1', '100')], { exchangeRate: '50.000000' }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      mkDoc(h, 'BILL', [stockLine(h, '1', '100')], {
        currencyCode: 'SAR',
        exchangeRate: '0.500000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const implicit = await mkDoc(h, 'BILL', [stockLine(h, '1', '100')]);
    expect(implicit.exchangeRate).toBe('1.000000');
    const explicit = await mkDoc(h, 'BILL', [stockLine(h, '1', '100')], {
      exchangeRate: '1.0',
    });
    expect(explicit.exchangeRate).toBe('1.000000');
    await expect(
      h.purchasingService.updateDocument(h.adminCtx, implicit.id, {
        exchangeRate: '3.000000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const usd = await mkDoc(h, 'BILL', [stockLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.700000',
    });
    expect(usd.exchangeRate).toBe('3.700000');
    const toSar = await h.purchasingService.updateDocument(h.adminCtx, usd.id, {
      currencyCode: 'SAR',
    });
    expect(toSar.exchangeRate).toBe('1.000000');
  });

  it('M4: RECEIPT quantities are capped by the ORDER (cumulative per item)', async () => {
    const h = createPurchasingHarness();
    const order = await mkPostedOrder(h, '5');
    const mkGrn = (qty: string) =>
      mkDoc(h, 'RECEIPT', [stockLine(h, qty, '10')], {
        sourceDocumentId: order.id,
        warehouseId: h.ids.whRydId,
      });

    await postDoc(h, (await mkGrn('3')).id);
    const over = await mkGrn('3');
    await expect(postDoc(h, over.id)).rejects.toThrow(UnprocessableEntityException);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('3.000000');
    await expect(postDoc(h, (await mkGrn('2')).id)).resolves.toMatchObject({
      status: 'POSTED',
    });
    expect(h.getState().balances[0]!.qtyOnHand).toBe('5.000000');
  });

  it('M4: cumulative billed qty per item <= received qty (RECEIPT->BILL) and over-billing is rejected before touching GRNI', async () => {
    const h = createPurchasingHarness();
    const order = await mkPostedOrder(h, '10');
    const grn = await mkDoc(h, 'RECEIPT', [stockLine(h, '6', '10')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, grn.id);

    const mkBill = (qty: string) =>
      mkDoc(h, 'BILL', [stockLine(h, qty, '10')], {
        sourceDocumentId: grn.id,
        supplierInvoiceNo: `S-${qty}-${Math.random()}`,
      });
    await postDoc(h, (await mkBill('4')).id);
    const jeCount = h.getState().jeEntries.length;
    const tooMuch = await mkBill('4');
    await expect(postDoc(h, tooMuch.id)).rejects.toThrow(/exceeds received quantity/);
    expect(h.getState().jeEntries.length).toBe(jeCount);
    await expect(postDoc(h, (await mkBill('2')).id)).resolves.toMatchObject({
      status: 'POSTED',
    });
    const exhausted = await mkBill('1');
    await expect(postDoc(h, exhausted.id)).rejects.toThrow(UnprocessableEntityException);
  });

  it('M4: order-level billed cap across receipts, and warehouse BILL vs POSTED RECEIPT double-receive guard in both directions', async () => {
    const h = createPurchasingHarness();
    const order = await mkPostedOrder(h, '4');
    const grn1 = await mkDoc(h, 'RECEIPT', [stockLine(h, '3', '10')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, grn1.id);
    const bill1 = await mkDoc(h, 'BILL', [stockLine(h, '3', '10')], {
      sourceDocumentId: grn1.id,
    });
    await postDoc(h, bill1.id);
    const grn2 = await mkDoc(h, 'RECEIPT', [stockLine(h, '1', '10')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, grn2.id);
    // received 4 (== ordered); a direct bill from the ORDER for 2 would bill 5 in total
    const billFromOrder = await mkDoc(h, 'BILL', [stockLine(h, '2', '10')], {
      sourceDocumentId: order.id,
    });
    await expect(postDoc(h, billFromOrder.id)).rejects.toThrow(
      UnprocessableEntityException,
    );
    const bill2 = await mkDoc(h, 'BILL', [stockLine(h, '1', '10')], {
      sourceDocumentId: grn2.id,
    });
    await expect(postDoc(h, bill2.id)).resolves.toMatchObject({ status: 'POSTED' });

    // warehouse BILL on an ORDER that has POSTED receipts would receive stock twice
    const o2 = await mkPostedOrder(h, '2');
    const g = await mkDoc(h, 'RECEIPT', [stockLine(h, '2', '10')], {
      sourceDocumentId: o2.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, g.id);
    const stockBefore = h.getState().balances[0]!.qtyOnHand;
    const whBill = await mkDoc(h, 'BILL', [stockLine(h, '2', '10')], {
      sourceDocumentId: o2.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, whBill.id)).rejects.toThrow(ConflictException);
    expect(h.getState().balances[0]!.qtyOnHand).toBe(stockBefore);

    // ... and the reverse order: stock-receiving bill first, then a RECEIPT
    const o3 = await mkPostedOrder(h, '2');
    const whBill3 = await mkDoc(h, 'BILL', [stockLine(h, '2', '10')], {
      sourceDocumentId: o3.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, whBill3.id);
    const lateGrn = await mkDoc(h, 'RECEIPT', [stockLine(h, '2', '10')], {
      sourceDocumentId: o3.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, lateGrn.id)).rejects.toThrow(ConflictException);
  });

  it('M5: DEBIT_NOTE maintains bill.creditedAmount on post/reverse, caps cumulative debit and requires a same-partner/currency POSTED BILL', async () => {
    const h = createPurchasingHarness();
    const bill = await mkDoc(h, 'BILL', [svcLine(h, '2', '500')]);
    await postDoc(h, bill.id);
    expect(stored(h, bill.id).grandTotal).toBe('1150.0000');
    expect(stored(h, bill.id).creditedAmount).toBe('0.0000');

    const mkDn = (qty: string) =>
      mkDoc(h, 'DEBIT_NOTE', [svcLine(h, qty, '500')], {
        sourceDocumentId: bill.id,
      });
    const dn1 = await mkDn('1');
    await postDoc(h, dn1.id);
    expect(stored(h, bill.id).creditedAmount).toBe('575.0000');
    const tooBig = await mkDn('2');
    await expect(postDoc(h, tooBig.id)).rejects.toThrow(UnprocessableEntityException);
    expect(stored(h, bill.id).creditedAmount).toBe('575.0000');
    const dn2 = await mkDn('1');
    await postDoc(h, dn2.id);
    expect(stored(h, bill.id).creditedAmount).toBe('1150.0000');

    // bill with POSTED debit notes cannot be reversed
    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, bill.id, {}),
    ).rejects.toThrow(/dependent documents are still POSTED/);
    await h.purchasingService.reverseDocument(h.adminCtx, dn2.id, {});
    expect(stored(h, bill.id).creditedAmount).toBe('575.0000');
    await h.purchasingService.reverseDocument(h.adminCtx, dn1.id, {});
    expect(stored(h, bill.id).creditedAmount).toBe('0.0000');
    const rev = await h.purchasingService.reverseDocument(h.adminCtx, bill.id, {});
    expect(rev.status).toBe('REVERSED');

    // no source -> cannot post; currency mismatch -> rejected at create
    const orphan = await mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '100')]);
    await expect(postDoc(h, orphan.id)).rejects.toThrow(/must reference a POSTED BILL/);
    const usdBill = await mkDoc(h, 'BILL', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    await postDoc(h, usdBill.id);
    await expect(
      mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '100')], {
        sourceDocumentId: usdBill.id,
      }),
    ).rejects.toThrow(/must match the source BILL currency/);

    // paid bills: debit allowed only while open balance stays >= 0
    const bill2 = await mkDoc(h, 'BILL', [svcLine(h, '2', '500')]);
    await postDoc(h, bill2.id);
    stored(h, bill2.id).paidAmount = '1000.0000';
    const dnPaid = await mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '500')], {
      sourceDocumentId: bill2.id,
    });
    await submit(h, dnPaid.id);
    await expect(
      h.purchasingService.postDocument(h.adminCtx, dnPaid.id, {}),
    ).rejects.toThrow(ConflictException);
    stored(h, bill2.id).paidAmount = '575.0000';
    await expect(
      h.purchasingService.postDocument(h.adminCtx, dnPaid.id, {}),
    ).resolves.toMatchObject({ status: 'POSTED' });
  });

  it('m5: a DEBIT_NOTE inherits the bill exchangeRate when omitted and any different rate is rejected (422) on create, PATCH and post', async () => {
    const h = createPurchasingHarness();
    const usdBill = await mkDoc(h, 'BILL', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.800000',
    });
    await postDoc(h, usdBill.id);
    const dn = await mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '100')], {
      sourceDocumentId: usdBill.id,
      currencyCode: 'USD',
    });
    expect(dn.exchangeRate).toBe('3.800000');
    await expect(
      mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '100')], {
        sourceDocumentId: usdBill.id,
        currencyCode: 'USD',
        exchangeRate: '3.750000',
      }),
    ).rejects.toThrow(/must equal the source BILL/);
    await expect(
      h.purchasingService.updateDocument(h.adminCtx, dn.id, { exchangeRate: '3.900000' }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      h.purchasingService.updateDocument(h.adminCtx, dn.id, { exchangeRate: '3.800000' }),
    ).resolves.toMatchObject({ exchangeRate: '3.800000' });

    stored(h, dn.id).exchangeRate = '3.900000';
    await submit(h, dn.id);
    await expect(h.purchasingService.postDocument(h.adminCtx, dn.id, {})).rejects.toThrow(
      /must equal the source BILL/,
    );
    stored(h, dn.id).exchangeRate = '3.800000';
    await expect(h.purchasingService.postDocument(h.adminCtx, dn.id, {})).resolves.toMatchObject({
      status: 'POSTED',
    });
  });

  it('m6: debiting a paid bill beyond its open balance is refused with a message that says to unallocate the payment first', async () => {
    const h = createPurchasingHarness();
    const bill = await mkDoc(h, 'BILL', [svcLine(h, '2', '500')]);
    await postDoc(h, bill.id);
    stored(h, bill.id).paidAmount = '1000.0000';
    const dn = await mkDoc(h, 'DEBIT_NOTE', [svcLine(h, '1', '500')], {
      sourceDocumentId: bill.id,
    });
    await submit(h, dn.id);
    await expect(h.purchasingService.postDocument(h.adminCtx, dn.id, {})).rejects.toThrow(
      /Unallocate \(reverse\) the payment first/,
    );
  });

  it('M3: posting and reversing a stock RECEIPT use ONE lock order: balances pre-locked -> stock counters -> journal (postEntry / reverseEntry) last', async () => {
    const h = createPurchasingHarness();
    const spies = [
      vi.spyOn(StockLedgerService.prototype, 'preLockBalances'),
      vi.spyOn(StockLedgerService.prototype, 'reverseVoucher'),
      vi.spyOn(PostingEngineService.prototype, 'postEntry'),
      vi.spyOn(PostingEngineService.prototype, 'reverseEntry'),
    ];
    const timeline = (...picks: Array<[string, (typeof spies)[number]]>) =>
      picks
        .flatMap(([label, spy]) => spy.mock.invocationCallOrder.map((n) => ({ n, label })))
        .sort((a, b) => a.n - b.n)
        .map((e) => e.label);
    try {
      const grn = await mkDoc(h, 'RECEIPT', [stockLine(h, '3', '10')], {
        warehouseId: h.ids.whRydId,
      });
      await postDoc(h, grn.id);
      expect(timeline(['preLockBalances', spies[0]!], ['postEntry', spies[2]!])).toEqual([
        'preLockBalances',
        'postEntry',
      ]);
      spies.forEach((s) => s.mockClear());
      await h.purchasingService.reverseDocument(h.adminCtx, grn.id, { reason: 'undo' });
      expect(
        timeline(
          ['reverseVoucher', spies[1]!],
          ['preLockBalances', spies[0]!],
          ['reverseEntry', spies[3]!],
        ),
      ).toEqual(['reverseVoucher', 'preLockBalances', 'reverseEntry']);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('M4: a GRN that recovers a negative position at a lower cost re-prices the stock and posts Dr Inventory / Cr GRNI (own cost) / Cr COGS (true-up)', async () => {
    const h = createPurchasingHarness();
    // 2 units were issued without cover at 10 (value -20)
    h.getState().balances.push({
      id: 'bal-neg',
      companyId: h.ids.companyId,
      warehouseId: h.ids.whRydId,
      itemId: h.ids.stockItemId,
      qtyOnHand: '-2.000000',
      avgUnitCost: '10.0000',
      totalValue: '-20.0000',
      updatedAt: new Date(),
    } as never);
    const grn = await mkDoc(h, 'RECEIPT', [stockLine(h, '5', '2')], {
      warehouseId: h.ids.whRydId,
    });
    const posted = await postDoc(h, grn.id);
    const bal = h.getState().balances.find((b) => b.itemId === h.ids.stockItemId)!;
    expect(bal).toMatchObject({ qtyOnHand: '3.000000', totalValue: '6.0000', avgUnitCost: '2.0000' });
    const lines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === posted.journalEntryId) as Array<{
      accountId: string;
      debit: string;
      credit: string;
    }>;
    const sum = (acc: string, side: 'debit' | 'credit') =>
      lines.filter((l) => l.accountId === acc).reduce((a, l) => a + Number(l[side]), 0);
    expect(sum(h.ids.accInvId, 'debit')).toBeCloseTo(26, 4);
    expect(sum(h.ids.accGrniId, 'credit')).toBeCloseTo(10, 4);
    expect(sum(h.ids.accCogsId, 'credit')).toBeCloseTo(16, 4);
    const totalDebit = lines.reduce((a, l) => a + Number(l.debit), 0);
    const totalCredit = lines.reduce((a, l) => a + Number(l.credit), 0);
    expect(totalDebit).toBeCloseTo(totalCredit, 4);
  });

  it('M4: warehouse DEBIT_NOTE returned quantity is capped by billed minus already-returned quantity', async () => {
    const h = createPurchasingHarness();
    const bill = await mkDoc(h, 'BILL', [stockLine(h, '5', '200')], {
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, bill.id);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('5.000000');

    const mkDn = (qty: string) =>
      mkDoc(h, 'DEBIT_NOTE', [stockLine(h, qty, '1')], {
        sourceDocumentId: bill.id,
        warehouseId: h.ids.whRydId,
      });
    const over = await mkDn('6');
    await expect(postDoc(h, over.id)).rejects.toThrow(/exceeds billed quantity/);
    await postDoc(h, (await mkDn('3')).id);
    const over2 = await mkDn('3');
    await expect(postDoc(h, over2.id)).rejects.toThrow(/exceeds billed quantity/);
    await postDoc(h, (await mkDn('2')).id);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('0.000000');
  });

  it('M4: a RECEIPT / ORDER with a POSTED child cannot be reversed (409) until the child is reversed', async () => {
    const h = createPurchasingHarness();
    const order = await mkPostedOrder(h, '3');
    const grn = await mkDoc(h, 'RECEIPT', [stockLine(h, '3', '10')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, grn.id);
    const bill = await mkDoc(h, 'BILL', [stockLine(h, '3', '10')], {
      sourceDocumentId: grn.id,
    });
    await postDoc(h, bill.id);

    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, grn.id, {}),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, order.id, {}),
    ).rejects.toThrow(ConflictException);
    expect(stored(h, grn.id).status).toBe('POSTED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('3.000000');

    await h.purchasingService.reverseDocument(h.adminCtx, bill.id, {});
    await h.purchasingService.reverseDocument(h.adminCtx, grn.id, {});
    await h.purchasingService.reverseDocument(h.adminCtx, order.id, {});
    expect(stored(h, order.id).status).toBe('REVERSED');
  });

  it('M8: approval thresholds use the BASE-currency amount (USD 2,000 @ 3.75 = 7,500 SAR >= 5,000 needs approval; USD 1,000 = 3,750 does not)', async () => {
    const h = createPurchasingHarness();
    const noTax = (qty: string, price: string) => ({
      itemId: h.ids.stockItemId,
      uomId: h.ids.uomPcsId,
      qty,
      unitPrice: price,
      discountAmount: '0.0000',
    });
    const big = await mkDoc(h, 'ORDER', [noTax('1', '2000')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    } as Record<string, unknown>);
    expect(big.grandTotal).toBe('2000.0000');
    expect((await submit(h, big.id)).status).toBe('PENDING_APPROVAL');

    const small = await mkDoc(h, 'ORDER', [noTax('1', '1000')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    } as Record<string, unknown>);
    expect((await submit(h, small.id)).status).toBe('APPROVED');
  });

  it('m3: a reversal postingDate earlier than the original posting date is rejected 422; same/later is accepted', async () => {
    const h = createPurchasingHarness();
    const bill = await mkDoc(h, 'BILL', [svcLine(h, '1', '100')], {
      docDate: '2026-05-10',
    });
    await postDoc(h, bill.id);
    await expect(
      h.purchasingService.reverseDocument(h.adminCtx, bill.id, {
        postingDate: '2026-05-09',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(stored(h, bill.id).status).toBe('POSTED');
    const rev = await h.purchasingService.reverseDocument(h.adminCtx, bill.id, {
      postingDate: '2026-05-10',
    });
    expect(rev.status).toBe('REVERSED');
  });

  it('m2: line and document amounts >= 1e15 (and quantities >= 1e13) are rejected 422 before reaching the DB', async () => {
    const h = createPurchasingHarness();
    const base = (extra: Record<string, string>) =>
      ({
        itemId: h.ids.serviceItemId,
        uomId: h.ids.uomHrId,
        qty: '1',
        unitPrice: '1.0000',
        discountAmount: '0.0000',
        ...extra,
      }) as TestLine;
    await expect(
      mkDoc(h, 'BILL', [
        base({ qty: '9999999999.000000', unitPrice: '999999999999.0000' }),
      ]),
    ).rejects.toThrow(/maximum supported monetary amount/);
    const near = base({ unitPrice: '600000000000000.0000' });
    await expect(mkDoc(h, 'BILL', [near, near])).rejects.toThrow(
      UnprocessableEntityException,
    );
    await expect(
      mkDoc(h, 'BILL', [base({ unitPrice: '400000000000000.0000' })], {
        currencyCode: 'USD',
        exchangeRate: '3.750000',
      }),
    ).rejects.toThrow(/in base currency/);
    await expect(
      mkDoc(h, 'BILL', [base({ qty: '10000000000000', unitPrice: '0.0000' })]),
    ).rejects.toThrow(/maximum supported quantity/);
  });

  it('m6: the FX rounding plug is bounded; a document whose totals do not reconcile at its rate is rejected 422 instead of being plugged', async () => {
    const h = createPurchasingHarness();
    const bill = await mkDoc(h, 'BILL', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    stored(h, bill.id).grandTotal = '200.0000';
    await submit(h, bill.id);
    await expect(
      h.purchasingService.postDocument(h.adminCtx, bill.id, {}),
    ).rejects.toThrow(/exceeds the maximum allowed rounding drift/);
    expect(stored(h, bill.id).status).toBe('APPROVED');
    expect(h.getState().jeEntries).toHaveLength(0);
  });

  it('DTO bounds: at most 500 lines and 100 customData keys on create/update', () => {
    const line = {
      itemId: '88888888-8888-4888-8888-888888888801',
      uomId: '77777777-7777-4777-8777-777777777701',
      qty: '1',
      unitPrice: '1',
    };
    const base = {
      docType: 'BILL',
      partnerId: '66666666-6666-4666-8666-666666666602',
      docDate: '2026-05-01',
    };
    expect(
      createPurchaseDocumentBodySchema.safeParse({
        ...base,
        lines: Array.from({ length: 500 }, () => line),
      }).success,
    ).toBe(true);
    expect(
      createPurchaseDocumentBodySchema.safeParse({
        ...base,
        lines: Array.from({ length: 501 }, () => line),
      }).success,
    ).toBe(false);
    const keys = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(
      createPurchaseDocumentBodySchema.safeParse({
        ...base,
        lines: [line],
        customData: keys(101),
      }).success,
    ).toBe(false);
    expect(
      updatePurchaseDocumentSchema.safeParse({ customData: keys(101) }).success,
    ).toBe(false);
  });
});
