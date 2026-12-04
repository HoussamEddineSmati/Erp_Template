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
  salesDocumentLines,
  salesDocuments,
  stockBalances,
  stockLedgerEntries,
  workflowDefinitions,
  workflowSteps,
} from '@erp/database';
import {
  CORE_PERMISSIONS,
  decodeZatcaTlvQr,
  roundMoney,
  roundQty,
  toDecimal,
} from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_ANY_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import type { AuditService } from '../modules/core/audit/audit.service';
import { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { PrintingService } from '../modules/core/printing/printing.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import { WorkflowService } from '../modules/core/workflow/workflow.service';
import type { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';
import { StockLedgerService } from '../modules/domains/inventory/stock-ledger.service';
import type { WarehousesService } from '../modules/domains/inventory/warehouses.service';
import type { MasterDataService } from '../modules/domains/master-data/master-data.service';
import { SalesController } from '../modules/domains/sales/sales.controller';
import {
  createSalesDocumentBodySchema,
  postSalesDocumentSchema,
  reverseSalesDocumentSchema,
  updateSalesDocumentSchema,
  workflowCommentBodySchema,
} from '../modules/domains/sales/sales.dto';
import { SalesService } from '../modules/domains/sales/sales.service';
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

function createSalesHarness(opts?: {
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
  const ownUserId = '44444444-4444-4444-8444-444444444499';

  const roleAdminId = '55555555-5555-4555-8555-555555555551';
  const roleFinanceMgrId = '55555555-5555-4555-8555-555555555552';
  const roleSalesUserId = '55555555-5555-4555-8555-555555555553';

  const custId = '66666666-6666-4666-8666-666666666601';
  const suppId = '66666666-6666-4666-8666-666666666602';
  const bothPartnerId = '66666666-6666-4666-8666-666666666603';

  const uomPcsId = '77777777-7777-4777-8777-777777777701';
  const uomBoxId = '77777777-7777-4777-8777-777777777702';
  const uomHrId = '77777777-7777-4777-8777-777777777703';

  const stockItemId = '88888888-8888-4888-8888-888888888801';
  const serviceItemId = '88888888-8888-4888-8888-888888888802';
  const altRevItemId = '88888888-8888-4888-8888-888888888803';

  const vat15Id = '99999999-9999-4999-8999-999999999915';
  const vat0Id = '99999999-9999-4999-8999-999999999900';

  const accArId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1120';
  const accInvId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1130';
  const accVatOutId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa2130';
  const accRevId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4110';
  const accRevAltId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4115';
  const accFxGainId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4210';
  const accCogsId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5110';
  const accFxLossId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5220';

  const wfSalesInvId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001';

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
      apAccountId: null,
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
      arAccountId: accArId,
      apAccountId: null,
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
      standardCost: '2000.0000',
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
    {
      id: altRevItemId,
      companyId,
      sku: 'ITEM-004',
      nameEn: 'Training Hour',
      nameAr: 'ساعة تدريب',
      categoryId: 'cat-alt-rev',
      baseUomId: uomHrId,
      itemType: 'SERVICE' as const,
      standardCost: '0.0000',
      allowNegativeStock: false,
      isActive: true,
    },
  ];

  const accountRows = [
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
      id: accVatOutId,
      companyId,
      code: '2130',
      nameEn: 'VAT Output',
      accountType: 'LIABILITY',
      subType: 'VAT_OUTPUT',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'CREDIT',
      isActive: true,
    },
    {
      id: accRevId,
      companyId,
      code: '4110',
      nameEn: 'Sales Revenue',
      accountType: 'REVENUE',
      subType: 'SALES_REVENUE',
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
      id: accRevAltId,
      companyId,
      code: '4115',
      nameEn: 'Training Revenue',
      accountType: 'REVENUE',
      subType: null,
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
      id: wfSalesInvId,
      companyId,
      docType: 'SALES_INVOICE',
      nameEn: 'High-Value Sales Invoice Approval',
      nameAr: 'اعتماد فواتير المبيعات عالية القيمة',
      minAmount: '10000.0000',
      isActive: true,
    },
  ];

  const wfSteps = [
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccc0001',
      workflowDefinitionId: wfSalesInvId,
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
          id: 'cf-req-1',
          companyId,
          entityType: 'sales_document',
          fieldKey: 'sales_channel',
          fieldType: 'SELECT',
          labelEn: 'Sales Channel',
          labelAr: 'قناة البيع',
          isRequired: true,
          validationRules: { options: ['OPT_A', 'OPT_B'] },
          sortOrder: 1,
          isActive: true,
        },
      ]
    : [];

  let salesDocs: Array<Record<string, unknown>> = [];
  let salesLines: Array<Record<string, unknown>> = [];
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
      const lineage = handleLineageQuery('sales', text, params, salesDocs, salesLines);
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

      if (text.includes('FROM sales_documents') && text.includes('FOR UPDATE')) {
        const [docId, cId] = params as [string, string];
        const match = salesDocs.find(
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
                  qr_payload: match.qrPayload ?? null,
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
        const filterRows = (vals: unknown[]): Array<Record<string, unknown>> => {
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
              // either inArray(id) or (companyId, true, false)
              if (vals.includes(true) && vals.includes(false)) {
                return accountRows.filter((a) => a.isActive && !a.isGroup);
              }
              const ids = vals.filter((v) => typeof v === 'string');
              return accountRows.filter((a) => ids.includes(a.id));
            }
            return accountRows;
          }
          if (table === partners) {
            const pId = vals.find((v) => typeof v === 'string' && v.startsWith('6666'));
            if (pId) {
              return partnerRows.filter((p) => p.id === pId);
            }
            return partnerRows;
          }
          if (table === customFieldDefinitions) {
            return cfDefs.filter((d) => d.isActive === true);
          }
          if (table === workflowDefinitions) {
            const docTypeVal = vals.find((v) => typeof v === 'string' && v !== companyId);
            return wfDefs.filter(
              (d) => d.docType === docTypeVal && d.isActive === true,
            );
          }
          if (table === workflowSteps) {
            const ids = vals.filter((v) => typeof v === 'string');
            return wfSteps.filter((s) => ids.includes(s.workflowDefinitionId));
          }
          if (table === salesDocuments) {
            if (vals.some((v) => typeof v === 'string' && salesDocs.some((d) => d.id === v))) {
              const docId = vals.find((v) => salesDocs.some((d) => d.id === v));
              return salesDocs.filter((d) => d.id === docId && d.companyId === companyId);
            }
            // list query filtering
            return salesDocs.filter((d) => {
              if (d.companyId !== companyId) return false;
              const docTypes = vals.filter((v) =>
                ['QUOTATION', 'ORDER', 'DELIVERY', 'INVOICE', 'CREDIT_NOTE'].includes(
                  String(v),
                ),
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
                  ownUserId,
                ].includes(String(v)),
              );
              if (userIds.length > 0 && !userIds.includes(d.createdByUserId)) {
                return false;
              }
              return true;
            });
          }
          if (table === salesDocumentLines) {
            const docId = vals[0];
            return salesLines.filter((l) => l.documentId === docId);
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
            // inArray(reversalOfEntryId, ids)
            const ids = vals.filter((v) => typeof v === 'string' && v !== companyId);
            return stockLedger.filter(
              (e) =>
                e.companyId === companyId &&
                typeof e.reversalOfEntryId === 'string' &&
                ids.includes(e.reversalOfEntryId),
            );
          }
          if (table === journalEntries) {
            const idVal = vals.find((v) => typeof v === 'string' && v !== companyId);
            return jeEntries.filter((e) => e.id === idVal && e.companyId === companyId);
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
            const matched = filterRows(vals);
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

            resultPromise.limit = vi.fn(async (n: number) => matched.slice(0, n));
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
          if (table === salesDocuments) salesDocs.push(rec);
          else if (table === salesDocumentLines) salesLines.push(rec);
          else if (table === stockLedgerEntries) stockLedger.push(rec);
          else if (table === journalEntries) jeEntries.push(rec);
          else if (table === journalEntryLines) jeLines.push(rec);
          else if (table === auditLogs) auditLogs.push(rec);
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
            table === salesDocuments
              ? salesDocs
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
        if (table === salesDocumentLines) {
          salesLines = salesLines.filter((l) => l.documentId !== docId);
        }
        return [];
      }),
    })),
  };

  const mockDb = {
    ...exec,
    transaction: vi.fn(
      async (cb: (tx: ErpTransaction) => Promise<unknown>) => {
        const snapSalesDocs = structuredClone(salesDocs);
        const snapSalesLines = structuredClone(salesLines);
        const snapBalances = structuredClone(balances);
        const snapStockLedger = structuredClone(stockLedger);
        const snapJeEntries = structuredClone(jeEntries);
        const snapJeLines = structuredClone(jeLines);
        const snapAuditLogs = structuredClone(auditLogs);
        const snapSeqCounters = { ...seqCounters };
        try {
          return await cb(exec as unknown as ErpTransaction);
        } catch (err) {
          salesDocs = snapSalesDocs;
          salesLines = snapSalesLines;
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
    getPartnerOrThrow: vi.fn(async (_tx: unknown, cId: string, partnerId: string) => {
      const p = partnerRows.find((r) => r.id === partnerId && r.companyId === cId);
      if (!p) throw new Error('Partner not found');
      return p;
    }),
    getItemOrThrow: vi.fn(async (_tx: unknown, cId: string, itemId: string) => {
      const item = itemRows.find((r) => r.id === itemId && r.companyId === cId);
      if (!item) throw new Error('Item not found');
      return item;
    }),
    getCategoryAccounts: vi.fn(
      async (_tx: unknown, _cId: string, categoryId: string | null) => ({
        inventoryAccountId: accInvId,
        cogsAccountId: accCogsId,
        revenueAccountId:
          categoryId === 'cat-alt-rev' ? accRevAltId : accRevId,
      }),
    ),
    convertToBaseQty: vi.fn(
      async (
        _tx: unknown,
        input: { itemId: string; uomId?: string; qty: string | number; unitCost?: string | number },
      ) => {
        const item = itemRows.find((r) => r.id === input.itemId)!;
        const factor = input.uomId === uomBoxId && item.baseUomId === uomPcsId ? '12' : '1';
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
    getWarehouseOrThrow: vi.fn(async (_tx: unknown, cId: string, whId: string) => {
      const wh = warehouseRows.find((r) => r.id === whId && r.companyId === cId);
      if (!wh) throw new Error('Warehouse not found');
      return wh;
    }),
  } as unknown as WarehousesService;

  const accountingConfigService = {
    getTaxRateOrThrow: vi.fn(async (_tx: unknown, _cId: string, taxId: string) => {
      if (taxId === vat15Id) {
        return {
          id: vat15Id,
          companyId,
          code: 'VAT15',
          rate: '15.000000',
          outputAccountId: accVatOutId,
          inputAccountId: accVatOutId,
          isActive: true,
        };
      }
      return {
        id: vat0Id,
        companyId,
        code: 'VAT0',
        rate: '0.000000',
        outputAccountId: accVatOutId,
        inputAccountId: accVatOutId,
        isActive: true,
      };
    }),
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

  const printingService = {
    renderSalesDocumentHtml: vi.fn(async (_ctx, docId: string, locale: string) => ({
      html: `<html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><body>${docId}</body></html>`,
    })),
  } as unknown as PrintingService;

  const salesService = new SalesService(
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
    printingService,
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
    permissions: ['org:*:read', 'accounting:*:*', 'sales:invoice:*', 'printing:document:render'],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-finance',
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
    permissions: ['sales:invoice:read', 'sales:invoice:post'],
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-accountant',
  };

  const seedStock = (warehouseId: string, itemId: string, qty: string, unitCost: string) => {
    const qtyNum = roundQty(qty);
    const avg = roundMoney(unitCost);
    const val = roundMoney(toDecimal(qty).mul(unitCost));
    balances.push({
      id: randomUUID(),
      companyId,
      warehouseId,
      itemId,
      qtyOnHand: qtyNum,
      avgUnitCost: avg,
      totalValue: val,
      updatedAt: new Date(),
    });
  };

  return {
    salesService,
    sequenceService,
    printingService,
    adminCtx,
    financeCtx,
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
      altRevItemId,
      vat15Id,
      vat0Id,
      accArId,
      accInvId,
      accVatOutId,
      accRevId,
      accRevAltId,
      accFxGainId,
      accCogsId,
      accFxLossId,
    },
    seedStock,
    getState: () => ({
      salesDocs,
      salesLines,
      balances,
      stockLedger,
      jeEntries,
      jeLines,
      auditLogs,
    }),
  };
}

describe('SalesModule (F19)', () => {
  it('provisions the (branch, docType, fiscalYear) sequence via ensureSequence before nextValue, using the docDate year', async () => {
    const h = createSalesHarness();

    const draft = await h.salesService.createDocument(h.adminCtx, {
      docType: 'QUOTATION',
      partnerId: h.ids.custId,
      docDate: '2027-02-01',
      dueDate: '2027-02-28',
      customData: { projectRef: 'PRJ-02' },
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '100',
          discountAmount: '0',
          taxId: h.ids.vat15Id,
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
        docType: 'SQ',
        fiscalYear: 2027,
        prefix: 'SQ',
        padding: 5,
      },
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(
      next.mock.invocationCallOrder[0] as number,
    );
  });

  it('exposes @RequireAnyPermission metadata and parses empty/omitted action bodies via ZodValidationPipe', () => {
    const listAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      SalesController.prototype.listDocuments,
    );
    expect(listAnyPerms).toEqual([
      CORE_PERMISSIONS.sales.quotationRead,
      CORE_PERMISSIONS.sales.orderRead,
      CORE_PERMISSIONS.sales.deliveryRead,
      CORE_PERMISSIONS.sales.invoiceRead,
    ]);

    const postAnyPerms = Reflect.getMetadata(
      REQUIRED_ANY_PERMISSIONS_KEY,
      SalesController.prototype.postDocument,
    );
    expect(postAnyPerms).toContain(CORE_PERMISSIONS.sales.deliveryPost);
    expect(postAnyPerms).toContain(CORE_PERMISSIONS.sales.invoicePost);

    const commentPipe = new ZodValidationPipe(workflowCommentBodySchema);
    const postPipe = new ZodValidationPipe(postSalesDocumentSchema);
    const reversePipe = new ZodValidationPipe(reverseSalesDocumentSchema);
    const bodyMeta = { type: 'body' as const };

    expect(commentPipe.transform(undefined, bodyMeta)).toEqual({});
    expect(commentPipe.transform({}, bodyMeta)).toEqual({});
    expect(commentPipe.transform({ comment: 'Approved' }, bodyMeta)).toEqual({
      comment: 'Approved',
    });
    expect(postPipe.transform(undefined, bodyMeta)).toEqual({});
    expect(reversePipe.transform(undefined, bodyMeta)).toEqual({});

    const createPipe = new ZodValidationPipe(createSalesDocumentBodySchema);
    expect(() =>
      createPipe.transform(
        {
          docType: 'INVOICE',
          partnerId: '66666666-6666-4666-8666-666666666601',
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
  });

  it('computes decimal totals/VAT/discount on QUOTATION, supports ORDER conversion and DRAFT update, and blocks PATCH after POST', async () => {
    const h = createSalesHarness();

    const quote = await h.salesService.createDocument(h.adminCtx, {
      docType: 'QUOTATION',
      partnerId: h.ids.custId,
      docDate: '2026-03-01',
      dueDate: '2026-03-31',
      customData: { projectRef: 'PRJ-01' },
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '2',
          unitPrice: '3500',
          discountAmount: '100',
          taxId: h.ids.vat15Id,
        },
      ],
    });

    expect(quote.docNumber).toBe('SQ-RYD-2026-00001');
    expect(quote.status).toBe('DRAFT');
    expect(quote.subtotal).toBe('7000.0000');
    expect(quote.discountAmount).toBe('100.0000');
    expect(quote.taxTotal).toBe('1035.0000');
    expect(quote.grandTotal).toBe('7935.0000');
    expect(quote.qrPayload).toBeNull();
    expect(quote.customData).toEqual({ projectRef: 'PRJ-01' });

    const order = await h.salesService.createDocument(h.adminCtx, {
      docType: 'ORDER',
      sourceDocumentId: quote.id,
      partnerId: h.ids.custId,
      docDate: '2026-03-02',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '2',
          unitPrice: '3500',
          discountAmount: '100',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    expect(order.docNumber).toBe('SO-RYD-2026-00001');
    expect(order.sourceDocumentId).toBe(quote.id);

    const updatedOrder = await h.salesService.updateDocument(
      h.adminCtx,
      order.id,
      {
        notes: 'Updated before submit',
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '1',
            unitPrice: '1000',
            discountAmount: '0.0000',
            taxId: h.ids.vat15Id,
          },
        ],
      },
    );
    expect(updatedOrder.grandTotal).toBe('1150.0000');

    await h.salesService.submitDocument(h.adminCtx, order.id, {});
    await h.salesService.postDocument(h.adminCtx, order.id, {});

    await expect(
      h.salesService.updateDocument(h.adminCtx, order.id, { notes: 'Illegal' }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects SUPPLIER-only partner, dueDate < docDate, discount > subtotal, missing DELIVERY warehouse, and enforces required active custom fields', async () => {
    const h = createSalesHarness();

    await expect(
      h.salesService.createDocument(h.adminCtx, {
        docType: 'INVOICE',
        partnerId: h.ids.suppId,
        docDate: '2026-03-01',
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
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      h.salesService.createDocument(h.adminCtx, {
        docType: 'INVOICE',
        partnerId: h.ids.custId,
        docDate: '2026-03-10',
        dueDate: '2026-03-01',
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
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.salesService.createDocument(h.adminCtx, {
        docType: 'INVOICE',
        partnerId: h.ids.custId,
        docDate: '2026-03-10',
        customData: {},
        lines: [
          {
            itemId: h.ids.stockItemId,
            uomId: h.ids.uomPcsId,
            qty: '1',
            unitPrice: '100',
            discountAmount: '150',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      h.salesService.createDocument(h.adminCtx, {
        docType: 'DELIVERY',
        partnerId: h.ids.custId,
        docDate: '2026-03-10',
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
    ).rejects.toThrow(BadRequestException);

    const hReq = createSalesHarness({ withRequiredCustomField: true });
    await expect(
      hReq.salesService.createDocument(hReq.adminCtx, {
        docType: 'INVOICE',
        partnerId: hReq.ids.custId,
        docDate: '2026-03-10',
        customData: { projectRef: 'PRJ-1' },
        lines: [
          {
            itemId: hReq.ids.serviceItemId,
            uomId: hReq.ids.uomHrId,
            qty: '1',
            unitPrice: '400',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    const validCfDoc = await hReq.salesService.createDocument(hReq.adminCtx, {
      docType: 'INVOICE',
      partnerId: hReq.ids.custId,
      docDate: '2026-03-10',
      customData: { sales_channel: 'OPT_A', projectRef: 'PRJ-1' },
      lines: [
        {
          itemId: hReq.ids.serviceItemId,
          uomId: hReq.ids.uomHrId,
          qty: '1',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(validCfDoc.customData).toEqual({
      sales_channel: 'OPT_A',
      projectRef: 'PRJ-1',
    });
  });

  it('posts DELIVERY with Stock OUT (skipping SERVICE items) + COGS/Inventory JE, and rolls back on insufficient stock', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '5.000000', '2000.0000');

    const dn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-05',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '3',
          unitPrice: '3500',
          discountAmount: '0.0000',
        },
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '2',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });

    await h.salesService.submitDocument(h.adminCtx, dn.id, {});
    const postedDn = await h.salesService.postDocument(h.adminCtx, dn.id, {});

    expect(postedDn.status).toBe('POSTED');
    expect(postedDn.journalEntryId).toBeTruthy();

    const state = h.getState();
    expect(state.stockLedger).toHaveLength(1);
    expect(state.stockLedger[0]!.qtyDelta).toBe('-3.000000');
    expect(state.balances[0]!.qtyOnHand).toBe('2.000000');

    const je = state.jeEntries.find((e) => e.id === postedDn.journalEntryId);
    expect(je?.totalDebit).toBe('6000.0000');
    expect(je?.totalCredit).toBe('6000.0000');

    // Insufficient stock attempt rolls back cleanly
    const badDn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-06',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '10',
          unitPrice: '3500',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, badDn.id, {});
    await expect(
      h.salesService.postDocument(h.adminCtx, badDn.id, {}),
    ).rejects.toThrow(UnprocessableEntityException);

    const refreshedBadDn = await h.salesService.getDocumentById(
      h.adminCtx,
      badDn.id,
    );
    expect(refreshedBadDn.status).toBe('APPROVED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('2.000000');
  });

  it('posts direct INVOICE (no warehouseId) with AR/Revenue/VAT + ZATCA TLV QR, skips stock on DELIVERY -> INVOICE, and handles FX direct INVOICE with warehouseId', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '10.000000', '2000.0000');

    // 1. Direct INVOICE without warehouseId
    const directInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-03-10',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '2',
          unitPrice: '1000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    expect(directInv.qrPayload).toBeNull();

    await h.salesService.submitDocument(h.adminCtx, directInv.id, {});
    const postedDirect = await h.salesService.postDocument(
      h.adminCtx,
      directInv.id,
      {},
    );
    expect(postedDirect.status).toBe('POSTED');
    expect(postedDirect.qrPayload).toBeTruthy();

    const qrDecoded = decodeZatcaTlvQr(postedDirect.qrPayload!);
    expect(qrDecoded[1]).toBe('شركة النور للتجارة');
    expect(qrDecoded[2]).toBe('300000000000003');
    expect(qrDecoded[4]).toBe('2300.0000');
    expect(qrDecoded[5]).toBe('300.0000');
    expect(h.getState().stockLedger).toHaveLength(0);

    // 2. DELIVERY -> INVOICE (even with warehouseId supplied) must NOT duplicate stock OUT
    const dn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-11',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '3',
          unitPrice: '3000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, dn.id, {});
    await h.salesService.postDocument(h.adminCtx, dn.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('7.000000');

    const dnInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      sourceDocumentId: dn.id,
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-11',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '3',
          unitPrice: '1000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, dnInv.id, {});
    await h.salesService.postDocument(h.adminCtx, dnInv.id, {});
    // Stock unchanged after invoicing delivery
    expect(h.getState().balances[0]!.qtyOnHand).toBe('7.000000');
    expect(h.getState().stockLedger).toHaveLength(1);

    // 3. Direct FX USD INVOICE with warehouseId deducts stock & posts converted SAR (7500.0000) + COGS (2000.0000)
    const fxInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-12',
      currencyCode: 'USD',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '2000',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(fxInv.exchangeRate).toBe('3.750000');
    await h.salesService.submitDocument(h.adminCtx, fxInv.id, {});
    const postedFx = await h.salesService.postDocument(h.adminCtx, fxInv.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('6.000000');

    const fxJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedFx.journalEntryId);
    const arLine = fxJeLines.find((l) => l.accountId === h.ids.accArId);
    expect(arLine?.baseDebit).toBe('7500.0000');
  });

  it('enforces high-value INVOICE workflow (PENDING_APPROVAL -> FINANCE_MANAGER APPROVE / REJECT comment)', async () => {
    const h = createSalesHarness();

    const highInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-03-15',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '30',
          unitPrice: '400',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });

    // Cannot post DRAFT directly
    await expect(
      h.salesService.postDocument(h.adminCtx, highInv.id, {}),
    ).rejects.toThrow(ConflictException);

    const submitted = await h.salesService.submitDocument(
      h.adminCtx,
      highInv.id,
      {},
    );
    expect(submitted.status).toBe('PENDING_APPROVAL');

    // Non-finance Jeddah user blocked from approving RYD high-value invoice
    await expect(
      h.salesService.approveDocument(h.jeddahCtx, highInv.id, {}),
    ).rejects.toThrow(ForbiddenException);

    // Reject logs comment in auditLogs and returns to DRAFT
    const rejected = await h.salesService.rejectDocument(
      h.financeCtx,
      highInv.id,
      { comment: 'Missing PO attachment' },
    );
    expect(rejected.status).toBe('DRAFT');
    const rejectAudit = h
      .getState()
      .auditLogs.find(
        (a) => a.entityId === highInv.id && a.action === 'REJECT',
      );
    expect(
      (rejectAudit?.afterData as Record<string, unknown>)?.comment,
    ).toBe('Missing PO attachment');

    // Re-submit & approve by FINANCE_MANAGER -> post
    await h.salesService.submitDocument(h.adminCtx, highInv.id, {});
    const approved = await h.salesService.approveDocument(
      h.financeCtx,
      highInv.id,
      { comment: 'Verified' },
    );
    expect(approved.status).toBe('APPROVED');

    const posted = await h.salesService.postDocument(
      h.financeCtx,
      highInv.id,
      {},
    );
    expect(posted.status).toBe('POSTED');
  });

  it('posts CREDIT_NOTE inverse GL + QR, reverses POSTED DELIVERY/INVOICE atomically, and blocks paid/double reversal', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '5.000000', '2000.0000');

    const dn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-16',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '2',
          unitPrice: '3500',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, dn.id, {});
    await h.salesService.postDocument(h.adminCtx, dn.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('3.000000');

    // Reverse DELIVERY -> restores stock to 5.000000 and reverses COGS JE
    const revDn = await h.salesService.reverseDocument(h.adminCtx, dn.id, {
      reason: 'Customer cancelled',
    });
    expect(revDn.status).toBe('REVERSED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('5.000000');

    // Double reversal blocked
    await expect(
      h.salesService.reverseDocument(h.adminCtx, dn.id, {}),
    ).rejects.toThrow(ConflictException);

    // REVERSED -> SUBMIT/POST blocked
    await expect(
      h.salesService.submitDocument(h.adminCtx, dn.id, {}),
    ).rejects.toThrow(ConflictException);

    // INVOICE -> CREDIT_NOTE + paidAmount > 0 reversal guard
    const inv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-03-17',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '2',
          unitPrice: '500',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, inv.id, {});
    await h.salesService.postDocument(h.adminCtx, inv.id, {});

    const cn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'CREDIT_NOTE',
      sourceDocumentId: inv.id,
      partnerId: h.ids.custId,
      docDate: '2026-03-18',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '500',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, cn.id, {});
    const postedCn = await h.salesService.postDocument(h.adminCtx, cn.id, {});
    expect(postedCn.status).toBe('POSTED');
    expect(postedCn.qrPayload).toBeTruthy();

    const cnJeLines = h
      .getState()
      .jeLines.filter((l) => l.journalEntryId === postedCn.journalEntryId);
    const arCreditLine = cnJeLines.find((l) => l.accountId === h.ids.accArId);
    expect(arCreditLine?.baseCredit).toBe('575.0000');

    // Simulate allocated payment on invoice -> reversal must fail 409
    const storedInv = h.getState().salesDocs.find((d) => d.id === inv.id)!;
    storedInv.paidAmount = '100.0000';
    await expect(
      h.salesService.reverseDocument(h.adminCtx, inv.id, {}),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces per-docType RBAC, BRANCH/OWN scope isolation, and print HTML delegation', async () => {
    const h = createSalesHarness();

    const rydInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      branchId: h.ids.branchRydId,
      partnerId: h.ids.custId,
      docDate: '2026-03-20',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });

    const jedQuote = await h.salesService.createDocument(h.jeddahCtx, {
      docType: 'QUOTATION',
      branchId: h.ids.branchJedId,
      partnerId: h.ids.bothPartnerId,
      docDate: '2026-03-20',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });

    // Jeddah branch user cannot create or read RYD docs
    await expect(
      h.salesService.getDocumentById(h.jeddahCtx, rydInv.id),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      h.salesService.createDocument(h.jeddahCtx, {
        docType: 'QUOTATION',
        branchId: h.ids.branchRydId,
        partnerId: h.ids.custId,
        docDate: '2026-03-20',
        customData: {},
        lines: [
          {
            itemId: h.ids.serviceItemId,
            uomId: h.ids.uomHrId,
            qty: '1',
            unitPrice: '400',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    const jedList = await h.salesService.listDocuments(h.jeddahCtx, {
      page: 1,
      pageSize: 25,
    });
    expect(jedList.items.map((d) => d.id)).toEqual([jedQuote.id]);

    // Accountant can read INVOICE but gets 403 on QUOTATION read or INVOICE create
    await expect(
      h.salesService.getDocumentById(h.accountantCtx, rydInv.id),
    ).resolves.toMatchObject({ id: rydInv.id });
    await expect(
      h.salesService.getDocumentById(h.accountantCtx, jedQuote.id),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      h.salesService.createDocument(h.accountantCtx, {
        docType: 'INVOICE',
        partnerId: h.ids.custId,
        docDate: '2026-03-20',
        customData: {},
        lines: [
          {
            itemId: h.ids.serviceItemId,
            uomId: h.ids.uomHrId,
            qty: '1',
            unitPrice: '400',
            discountAmount: '0.0000',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    const html = await h.salesService.renderDocumentPrintHtml(
      h.adminCtx,
      rydInv.id,
      'ar',
    );
    expect(html).toContain('dir="rtl"');
    expect(html).toContain(rydInv.id);

    // OWN scope can read own doc, blocked from reading another user's doc in same branch
    const ownCtx: RequestContextData = {
      ...h.jeddahCtx,
      userId: '44444444-4444-4444-8444-444444444499',
      effectiveScope: 'OWN',
      dataScope: 'OWN',
    };
    const ownQuote = await h.salesService.createDocument(ownCtx, {
      docType: 'QUOTATION',
      branchId: h.ids.branchJedId,
      partnerId: h.ids.bothPartnerId,
      docDate: '2026-03-21',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });
    const ownList = await h.salesService.listDocuments(ownCtx, {
      page: 1,
      pageSize: 25,
    });
    expect(ownList.items.map((d) => d.id)).toEqual([ownQuote.id]);
    await expect(
      h.salesService.getDocumentById(ownCtx, jedQuote.id),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects posting INVOICE in closed fiscal period cleanly and supports stocked CREDIT_NOTE stock return', async () => {
    const closedHarness = createSalesHarness({ fiscalPeriodOpen: false });
    const inv = await closedHarness.salesService.createDocument(
      closedHarness.adminCtx,
      {
        docType: 'INVOICE',
        partnerId: closedHarness.ids.custId,
        docDate: '2026-03-25',
        customData: {},
        lines: [
          {
            itemId: closedHarness.ids.serviceItemId,
            uomId: closedHarness.ids.uomHrId,
            qty: '1',
            unitPrice: '500',
            discountAmount: '0.0000',
          },
        ],
      },
    );
    await closedHarness.salesService.submitDocument(
      closedHarness.adminCtx,
      inv.id,
      {},
    );
    await expect(
      closedHarness.salesService.postDocument(
        closedHarness.adminCtx,
        inv.id,
        {},
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    const afterFail = await closedHarness.salesService.getDocumentById(
      closedHarness.adminCtx,
      inv.id,
    );
    expect(afterFail.status).toBe('APPROVED');

    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '4.000000', '2000.0000');
    const stockedInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-26',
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
    });
    await h.salesService.submitDocument(h.adminCtx, stockedInv.id, {});
    await h.salesService.postDocument(h.adminCtx, stockedInv.id, {});
    expect(h.getState().balances[0]!.qtyOnHand).toBe('2.000000');

    const stockedCn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'CREDIT_NOTE',
      sourceDocumentId: stockedInv.id,
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-03-27',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '3000',
          discountAmount: '0.0000',
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, stockedCn.id, {});
    const postedCn = await h.salesService.postDocument(
      h.adminCtx,
      stockedCn.id,
      {},
    );
    expect(postedCn.status).toBe('POSTED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('3.000000');
  });

  it('supports idempotent approveDocument on auto-approved DELIVERY and low-value INVOICE while preserving 409 on DRAFT high-value, POSTED, and REVERSED', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '5.000000', '2000.0000');

    // 1. DELIVERY: submit -> approve (idempotent) -> post
    const dn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-04-01',
      customData: {},
      lines: [
        {
          itemId: h.ids.stockItemId,
          uomId: h.ids.uomPcsId,
          qty: '1',
          unitPrice: '3000',
          discountAmount: '0.0000',
        },
      ],
    });
    const submittedDn = await h.salesService.submitDocument(h.adminCtx, dn.id, {});
    expect(submittedDn.status).toBe('APPROVED');
    expect(submittedDn.currentWorkflowStep).toBe(0);

    const approvedDn = await h.salesService.approveDocument(h.adminCtx, dn.id, {
      comment: 'Confirmed dispatch',
    });
    expect(approvedDn.status).toBe('APPROVED');
    expect(approvedDn.createdAt).toEqual(dn.createdAt);
    expect('lines' in approvedDn ? approvedDn.lines : []).toHaveLength(1);

    const postedDn = await h.salesService.postDocument(h.adminCtx, dn.id, {});
    expect(postedDn.status).toBe('POSTED');

    // POSTED -> approve must still reject 409
    await expect(
      h.salesService.approveDocument(h.adminCtx, dn.id, {}),
    ).rejects.toThrow(ConflictException);

    // REVERSED -> approve must still reject 409
    await h.salesService.reverseDocument(h.adminCtx, dn.id, { reason: 'Undo' });
    await expect(
      h.salesService.approveDocument(h.adminCtx, dn.id, {}),
    ).rejects.toThrow(ConflictException);

    // 2. Low-value INVOICE (< 10000): submit -> approve (idempotent) -> post
    const lowInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-04-02',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '2',
          unitPrice: '1000',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    const submittedLow = await h.salesService.submitDocument(h.adminCtx, lowInv.id, {});
    expect(submittedLow.status).toBe('APPROVED');

    // Unauthorized accountant lacks sales:invoice:approve -> 403 even on auto-approved doc
    await expect(
      h.salesService.approveDocument(h.accountantCtx, lowInv.id, {}),
    ).rejects.toThrow(ForbiddenException);

    const approvedLow = await h.salesService.approveDocument(h.adminCtx, lowInv.id, {});
    expect(approvedLow.status).toBe('APPROVED');
    expect('lines' in approvedLow ? approvedLow.lines : []).toHaveLength(1);

    const postedLow = await h.salesService.postDocument(h.adminCtx, lowInv.id, {});
    expect(postedLow.status).toBe('POSTED');

    // 3. High-value INVOICE (>= 10000) in DRAFT -> approve must still reject 409
    const highDraftInv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-04-03',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '30',
          unitPrice: '400',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await expect(
      h.salesService.approveDocument(h.financeCtx, highDraftInv.id, {}),
    ).rejects.toThrow(ConflictException);
  });

  it('balances FX conversion rounding drift (±0.0001) on 6dp rates and multi-line foreign currency invoices', async () => {
    const h = createSalesHarness();

    // Case 1: USD 2.0000 + VAT15 @ 3.751234 (AR=8.6278 vs Rev 7.5025 + VAT 1.1254 = 8.6279)
    const fxInv6dp = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-04-05',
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
    await h.salesService.submitDocument(h.adminCtx, fxInv6dp.id, {});
    const posted6dp = await h.salesService.postDocument(h.adminCtx, fxInv6dp.id, {});
    expect(posted6dp.status).toBe('POSTED');

    const je6dp = h
      .getState()
      .jeEntries.find((e) => e.id === posted6dp.journalEntryId);
    expect(je6dp?.status).toBe('POSTED');
    expect(je6dp?.totalDebit).toBe(je6dp?.totalCredit);
    expect(je6dp?.totalDebit).toBe('8.6279');

    // Case 2: Multi-line USD @ 3.750000 across distinct revenue accounts (0.0010 + 0.0010 + VAT15)
    const fxMultiLine = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      partnerId: h.ids.custId,
      docDate: '2026-04-06',
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '0.0010',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
        {
          itemId: h.ids.altRevItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '0.0010',
          discountAmount: '0.0000',
          taxId: h.ids.vat15Id,
        },
      ],
    });
    await h.salesService.submitDocument(h.adminCtx, fxMultiLine.id, {});
    const postedMulti = await h.salesService.postDocument(
      h.adminCtx,
      fxMultiLine.id,
      {},
    );
    expect(postedMulti.status).toBe('POSTED');

    const jeMulti = h
      .getState()
      .jeEntries.find((e) => e.id === postedMulti.journalEntryId);
    expect(jeMulti?.status).toBe('POSTED');
    expect(jeMulti?.totalDebit).toBe(jeMulti?.totalCredit);
    expect(jeMulti?.totalDebit).toBe('0.0091');
  });

  it('rejects postDocument with 409 when linked DELIVERY sourceDocumentId was subsequently REVERSED', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '5.000000', '2000.0000');

    const dn = await h.salesService.createDocument(h.adminCtx, {
      docType: 'DELIVERY',
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-04-10',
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
    });
    await h.salesService.submitDocument(h.adminCtx, dn.id, {});
    await h.salesService.postDocument(h.adminCtx, dn.id, {});

    const inv = await h.salesService.createDocument(h.adminCtx, {
      docType: 'INVOICE',
      sourceDocumentId: dn.id,
      partnerId: h.ids.custId,
      warehouseId: h.ids.whRydId,
      docDate: '2026-04-10',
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
    });
    await h.salesService.submitDocument(h.adminCtx, inv.id, {});

    // Reverse the linked DELIVERY before posting the INVOICE
    await h.salesService.reverseDocument(h.adminCtx, dn.id, {
      reason: 'Cancelled delivery',
    });

    await expect(
      h.salesService.postDocument(h.adminCtx, inv.id, {}),
    ).rejects.toThrow(ConflictException);

    const unchangedInv = await h.salesService.getDocumentById(h.adminCtx, inv.id);
    expect(unchangedInv.status).toBe('APPROVED');
    expect(unchangedInv.journalEntryId).toBeNull();
  });

  it('resolves allowedBranchIds[0] in resolveBranchId when BRANCH/OWN user omits branchId and activeBranchId is null', async () => {
    const h = createSalesHarness();
    const branchUserNoActiveCtx: RequestContextData = {
      ...h.jeddahCtx,
      activeBranchId: null,
      branchId: null,
      allowedBranchIds: [h.ids.branchJedId],
    };

    const quote = await h.salesService.createDocument(branchUserNoActiveCtx, {
      docType: 'QUOTATION',
      partnerId: h.ids.bothPartnerId,
      docDate: '2026-04-12',
      customData: {},
      lines: [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '1',
          unitPrice: '400',
          discountAmount: '0.0000',
        },
      ],
    });
    expect(quote.branchId).toBe(h.ids.branchJedId);
  });
});

describe('SalesModule tier-5 hardening (R2: B1/M3/M5/M8/m2/m3)', () => {
  type Harness = ReturnType<typeof createSalesHarness>;
  interface TestLine {
    itemId: string;
    uomId: string;
    qty: string;
    unitPrice: string;
    discountAmount: string;
    taxId?: string;
  }

  const svcLine = (h: Harness, qty: string, unitPrice: string) => ({
    itemId: h.ids.serviceItemId,
    uomId: h.ids.uomHrId,
    qty,
    unitPrice,
    discountAmount: '0.0000',
    taxId: h.ids.vat15Id,
  });
  const stockLine = (h: Harness, qty: string, unitPrice: string) => ({
    itemId: h.ids.stockItemId,
    uomId: h.ids.uomPcsId,
    qty,
    unitPrice,
    discountAmount: '0.0000',
  });
  const mkDoc = (
    h: Harness,
    docType: 'ORDER' | 'DELIVERY' | 'INVOICE' | 'CREDIT_NOTE' | 'QUOTATION',
    lines: TestLine[],
    extra: Record<string, unknown> = {},
  ) =>
    h.salesService.createDocument(h.adminCtx, {
      docType,
      partnerId: h.ids.custId,
      docDate: '2026-05-01',
      customData: {},
      lines,
      ...extra,
    } as Parameters<Harness['salesService']['createDocument']>[1]);
  const postDoc = async (h: Harness, id: string) => {
    await h.salesService.submitDocument(h.adminCtx, id, {});
    return h.salesService.postDocument(h.adminCtx, id, {});
  };
  const stored = (h: Harness, id: string) =>
    h.getState().salesDocs.find((d) => d.id === id)!;

  it('B1: base-currency documents are forced to rate 1 and any other rate is rejected 422 on create and PATCH; foreign rates are kept', async () => {
    const h = createSalesHarness();

    await expect(
      mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], { exchangeRate: '50.000000' }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
        currencyCode: 'sar',
        exchangeRate: '0.100000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const explicitOne = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      exchangeRate: '1',
    });
    expect(explicitOne.exchangeRate).toBe('1.000000');
    const implicit = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')]);
    expect(implicit.exchangeRate).toBe('1.000000');

    await expect(
      h.salesService.updateDocument(h.adminCtx, implicit.id, {
        exchangeRate: '2.000000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // USD -> SAR documents keep the client supplied (or table) rate
    const usd = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.700000',
    });
    expect(usd.exchangeRate).toBe('3.700000');
    const usdTable = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
    });
    expect(usdTable.exchangeRate).toBe('3.750000');

    // switching a USD draft to SAR resets to 1; PATCH of unrelated fields on a USD doc keeps its rate
    const toSar = await h.salesService.updateDocument(h.adminCtx, usd.id, {
      currencyCode: 'SAR',
    });
    expect(toSar.exchangeRate).toBe('1.000000');
    const keepsRate = await h.salesService.updateDocument(h.adminCtx, usdTable.id, {
      notes: 'rate stays',
    });
    expect(keepsRate.exchangeRate).toBe('3.750000');
  });

  it('M3: DELIVERY quantities are capped by the ORDER (cumulative, per item) at post time', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '20.000000', '2000.0000');
    const order = await mkDoc(h, 'ORDER', [stockLine(h, '5', '100')]);
    await postDoc(h, order.id);

    const mkDn = (qty: string) =>
      mkDoc(h, 'DELIVERY', [stockLine(h, qty, '100')], {
        sourceDocumentId: order.id,
        warehouseId: h.ids.whRydId,
      });

    const dn1 = await mkDn('3');
    await postDoc(h, dn1.id);
    const dn2 = await mkDn('3');
    await expect(postDoc(h, dn2.id)).rejects.toThrow(UnprocessableEntityException);
    expect(stored(h, dn2.id).status).not.toBe('POSTED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('17.000000');

    const dn3 = await mkDn('2');
    await expect(postDoc(h, dn3.id)).resolves.toMatchObject({ status: 'POSTED' });

    // an item that is not on the order has zero capacity
    const alien = await mkDoc(h, 'DELIVERY', [svcLine(h, '1', '10')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, alien.id)).rejects.toThrow(/exceeds ordered quantity/);
  });

  it('M3: at most one POSTED INVOICE per DELIVERY, invoice qty <= delivered qty, and order-level cap across deliveries', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '20.000000', '2000.0000');
    const order = await mkDoc(h, 'ORDER', [stockLine(h, '4', '100')]);
    await postDoc(h, order.id);
    const dn = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '100')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, dn.id);

    const tooMany = await mkDoc(h, 'INVOICE', [stockLine(h, '5', '100')], {
      sourceDocumentId: dn.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, tooMany.id)).rejects.toThrow(UnprocessableEntityException);

    const inv1 = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: dn.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, inv1.id);
    const inv2 = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: dn.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, inv2.id)).rejects.toThrow(ConflictException);
    // invoicing a delivery never touches stock (skip logic): still 18 on hand
    expect(h.getState().balances[0]!.qtyOnHand).toBe('18.000000');

    // second delivery of 2 + its invoice fits the order (4); a third delivery does not
    const dn2 = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '100')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, dn2.id);
    const inv3 = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: dn2.id,
    });
    await expect(postDoc(h, inv3.id)).resolves.toMatchObject({ status: 'POSTED' });
    const dn3 = await mkDoc(h, 'DELIVERY', [stockLine(h, '1', '100')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, dn3.id)).rejects.toThrow(UnprocessableEntityException);
  });

  it('M3: a stock-deducting INVOICE on an ORDER cannot coexist with POSTED deliveries (double deduction) in either order; non-stock invoices are capped by the order', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '20.000000', '2000.0000');

    // delivery first -> warehouse invoice from the same ORDER is rejected 409
    const o1 = await mkDoc(h, 'ORDER', [stockLine(h, '2', '100')]);
    await postDoc(h, o1.id);
    const d1 = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '100')], {
      sourceDocumentId: o1.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, d1.id);
    const invWh = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: o1.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, invWh.id)).rejects.toThrow(ConflictException);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('18.000000');
    // ... but a non-stock invoice of the order is fine (billing only)
    const invNoWh = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: o1.id,
    });
    await expect(postDoc(h, invNoWh.id)).resolves.toMatchObject({ status: 'POSTED' });
    // ... once; the order is now fully invoiced
    const invNoWh2 = await mkDoc(h, 'INVOICE', [stockLine(h, '1', '100')], {
      sourceDocumentId: o1.id,
    });
    await expect(postDoc(h, invNoWh2.id)).rejects.toThrow(UnprocessableEntityException);

    // warehouse invoice first -> delivery of the same ORDER is rejected 409
    const o2 = await mkDoc(h, 'ORDER', [stockLine(h, '2', '100')]);
    await postDoc(h, o2.id);
    const invFirst = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: o2.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, invFirst.id);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('16.000000');
    const dLate = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '100')], {
      sourceDocumentId: o2.id,
      warehouseId: h.ids.whRydId,
    });
    await expect(postDoc(h, dLate.id)).rejects.toThrow(ConflictException);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('16.000000');
  });

  it('M5/M3: CREDIT_NOTE maintains invoice.creditedAmount on post/reverse, caps cumulative credit, and blocks reversing a document with POSTED children', async () => {
    const h = createSalesHarness();
    const inv = await mkDoc(h, 'INVOICE', [svcLine(h, '2', '500')]);
    await postDoc(h, inv.id);
    expect(stored(h, inv.id).grandTotal).toBe('1150.0000');
    expect(stored(h, inv.id).creditedAmount).toBe('0.0000');

    const mkCn = (qty: string) =>
      mkDoc(h, 'CREDIT_NOTE', [svcLine(h, qty, '500')], {
        sourceDocumentId: inv.id,
      });

    const cn1 = await mkCn('1');
    await postDoc(h, cn1.id);
    expect(stored(h, inv.id).creditedAmount).toBe('575.0000');

    // 575 + 1150 > 1150
    const cnTooBig = await mkCn('2');
    await expect(postDoc(h, cnTooBig.id)).rejects.toThrow(UnprocessableEntityException);
    expect(stored(h, inv.id).creditedAmount).toBe('575.0000');

    const cn2 = await mkCn('1');
    await postDoc(h, cn2.id);
    expect(stored(h, inv.id).creditedAmount).toBe('1150.0000');
    const cn3 = await mkCn('1');
    await expect(postDoc(h, cn3.id)).rejects.toThrow(UnprocessableEntityException);

    // invoice with POSTED credit notes cannot be reversed
    await expect(
      h.salesService.reverseDocument(h.adminCtx, inv.id, {}),
    ).rejects.toThrow(/dependent documents are still POSTED/);
    await expect(
      h.salesService.reverseDocument(h.adminCtx, inv.id, {}),
    ).rejects.toThrow(ConflictException);

    // reversing a CN gives the credit back; once none is POSTED the invoice can be reversed
    await h.salesService.reverseDocument(h.adminCtx, cn2.id, {});
    expect(stored(h, inv.id).creditedAmount).toBe('575.0000');
    await h.salesService.reverseDocument(h.adminCtx, cn1.id, {});
    expect(stored(h, inv.id).creditedAmount).toBe('0.0000');
    const revInv = await h.salesService.reverseDocument(h.adminCtx, inv.id, {});
    expect(revInv.status).toBe('REVERSED');
  });

  it('M5: CREDIT_NOTE must reference a POSTED INVOICE of same partner/currency and may not push the open balance negative', async () => {
    const h = createSalesHarness();

    const orphan = await mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '100')]);
    await expect(postDoc(h, orphan.id)).rejects.toThrow(/must reference a POSTED INVOICE/);

    const usdInv = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    await postDoc(h, usdInv.id);
    // CN currency (default SAR) differs from the USD invoice -> rejected at create
    await expect(
      mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '100')], {
        sourceDocumentId: usdInv.id,
      }),
    ).rejects.toThrow(/must match the source INVOICE currency/);
    const usdCn = await mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '100')], {
      sourceDocumentId: usdInv.id,
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    await expect(postDoc(h, usdCn.id)).resolves.toMatchObject({ status: 'POSTED' });
    expect(stored(h, usdInv.id).creditedAmount).toBe('115.0000');

    // paid invoices can be credited only while open balance stays >= 0
    const inv = await mkDoc(h, 'INVOICE', [svcLine(h, '2', '500')]);
    await postDoc(h, inv.id);
    stored(h, inv.id).paidAmount = '1000.0000';
    const cnPaid = await mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '500')], {
      sourceDocumentId: inv.id,
    });
    await h.salesService.submitDocument(h.adminCtx, cnPaid.id, {});
    await expect(
      h.salesService.postDocument(h.adminCtx, cnPaid.id, {}),
    ).rejects.toThrow(ConflictException);
    stored(h, inv.id).paidAmount = '575.0000';
    await expect(
      h.salesService.postDocument(h.adminCtx, cnPaid.id, {}),
    ).resolves.toMatchObject({ status: 'POSTED' });
    expect(stored(h, inv.id).creditedAmount).toBe('575.0000');
    // open balance = grandTotal - paid - credited = 0
  });

  it('m5: a CREDIT_NOTE inherits the invoice exchangeRate when omitted and any different rate is rejected (422) on create, PATCH and post', async () => {
    const h = createSalesHarness();
    const usdInv = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.800000',
    });
    await postDoc(h, usdInv.id);

    // omitted rate: inherited from the invoice (the dated rate table would say 3.75)
    const cn = await mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '100')], {
      sourceDocumentId: usdInv.id,
      currencyCode: 'USD',
    });
    expect(cn.exchangeRate).toBe('3.800000');

    await expect(
      mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '100')], {
        sourceDocumentId: usdInv.id,
        currencyCode: 'USD',
        exchangeRate: '3.750000',
      }),
    ).rejects.toThrow(/exchangeRate 3.750000 must equal the source INVOICE/);

    // PATCH: a different rate is rejected even though no lineage field changed; the same rate passes
    await expect(
      h.salesService.updateDocument(h.adminCtx, cn.id, { exchangeRate: '3.900000' }),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      h.salesService.updateDocument(h.adminCtx, cn.id, { exchangeRate: '3.800000' }),
    ).resolves.toMatchObject({ exchangeRate: '3.800000' });

    // post: a draft whose rate drifted (e.g. edited before this rule) cannot be posted
    stored(h, cn.id).exchangeRate = '3.900000';
    await h.salesService.submitDocument(h.adminCtx, cn.id, {});
    await expect(h.salesService.postDocument(h.adminCtx, cn.id, {})).rejects.toThrow(
      /must equal the source INVOICE/,
    );
    stored(h, cn.id).exchangeRate = '3.800000';
    await expect(h.salesService.postDocument(h.adminCtx, cn.id, {})).resolves.toMatchObject({
      status: 'POSTED',
    });
  });

  it('m6: crediting a paid invoice beyond its open balance is refused with a message that says to unallocate the payment first', async () => {
    const h = createSalesHarness();
    const inv = await mkDoc(h, 'INVOICE', [svcLine(h, '2', '500')]);
    await postDoc(h, inv.id);
    stored(h, inv.id).paidAmount = '1000.0000';
    const cn = await mkDoc(h, 'CREDIT_NOTE', [svcLine(h, '1', '500')], {
      sourceDocumentId: inv.id,
    });
    await h.salesService.submitDocument(h.adminCtx, cn.id, {});
    await expect(h.salesService.postDocument(h.adminCtx, cn.id, {})).rejects.toThrow(
      /Unallocate \(reverse\) the payment first/,
    );
    await expect(h.salesService.postDocument(h.adminCtx, cn.id, {})).rejects.toThrow(
      ConflictException,
    );
  });

  it('M3: posting and reversing a stock DELIVERY use ONE lock order: balances pre-locked -> stock counters -> journal (postEntry / reverseEntry) last', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '5.000000', '2000.0000');
    const order: string[] = [];
    const spies = [
      vi.spyOn(StockLedgerService.prototype, 'preLockBalances'),
      vi.spyOn(StockLedgerService.prototype, 'reverseVoucher'),
      vi.spyOn(PostingEngineService.prototype, 'postEntry'),
      vi.spyOn(PostingEngineService.prototype, 'reverseEntry'),
    ];
    try {
      const dn = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '3500')], {
        warehouseId: h.ids.whRydId,
      });
      await postDoc(h, dn.id);
      const record = (label: string, spy: (typeof spies)[number]) =>
        spy.mock.invocationCallOrder.map((n) => ({ n, label }));
      const posting = [
        ...record('preLockBalances', spies[0]!),
        ...record('postEntry', spies[2]!),
      ].sort((a, b) => a.n - b.n);
      expect(posting.map((e) => e.label)).toEqual(['preLockBalances', 'postEntry']);

      spies.forEach((s) => s.mockClear());
      await h.salesService.reverseDocument(h.adminCtx, dn.id, { reason: 'undo' });
      const reversing = [
        ...record('reverseVoucher', spies[1]!),
        ...record('preLockBalances', spies[0]!),
        ...record('reverseEntry', spies[3]!),
      ].sort((a, b) => a.n - b.n);
      order.push(...reversing.map((e) => e.label));
      // stock side (which pre-locks the voucher balances) strictly before the journal reversal
      expect(order).toEqual(['reverseVoucher', 'preLockBalances', 'reverseEntry']);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('M3: warehouse CREDIT_NOTE returned quantity is capped by invoiced minus already-returned quantity', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '10.000000', '2000.0000');
    const inv = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '3000')], {
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, inv.id);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('8.000000');

    const mkCn = (qty: string) =>
      mkDoc(h, 'CREDIT_NOTE', [stockLine(h, qty, '1')], {
        sourceDocumentId: inv.id,
        warehouseId: h.ids.whRydId,
      });
    const cnOver = await mkCn('3');
    await expect(postDoc(h, cnOver.id)).rejects.toThrow(/exceeds invoiced quantity/);
    expect(h.getState().balances[0]!.qtyOnHand).toBe('8.000000');

    const cn1 = await mkCn('1');
    await postDoc(h, cn1.id);
    const cn2 = await mkCn('2');
    await expect(postDoc(h, cn2.id)).rejects.toThrow(/exceeds invoiced quantity/);
    const cn3 = await mkCn('1');
    await expect(postDoc(h, cn3.id)).resolves.toMatchObject({ status: 'POSTED' });
    expect(h.getState().balances[0]!.qtyOnHand).toBe('10.000000');
  });

  it('M3: a DELIVERY / ORDER with a POSTED child cannot be reversed (409) until the child is reversed', async () => {
    const h = createSalesHarness();
    h.seedStock(h.ids.whRydId, h.ids.stockItemId, '10.000000', '2000.0000');
    const order = await mkDoc(h, 'ORDER', [stockLine(h, '2', '100')]);
    await postDoc(h, order.id);
    const dn = await mkDoc(h, 'DELIVERY', [stockLine(h, '2', '100')], {
      sourceDocumentId: order.id,
      warehouseId: h.ids.whRydId,
    });
    await postDoc(h, dn.id);
    const inv = await mkDoc(h, 'INVOICE', [stockLine(h, '2', '100')], {
      sourceDocumentId: dn.id,
    });
    await postDoc(h, inv.id);

    await expect(h.salesService.reverseDocument(h.adminCtx, dn.id, {})).rejects.toThrow(
      ConflictException,
    );
    await expect(
      h.salesService.reverseDocument(h.adminCtx, order.id, {}),
    ).rejects.toThrow(ConflictException);
    expect(stored(h, dn.id).status).toBe('POSTED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('8.000000');

    await h.salesService.reverseDocument(h.adminCtx, inv.id, {});
    await h.salesService.reverseDocument(h.adminCtx, dn.id, {});
    await h.salesService.reverseDocument(h.adminCtx, order.id, {});
    expect(stored(h, order.id).status).toBe('REVERSED');
    expect(h.getState().balances[0]!.qtyOnHand).toBe('10.000000');
  });

  it('M8: approval thresholds use the BASE-currency amount (USD 5,000 @ 3.75 = 18,750 SAR needs approval; USD 2,000 @ 3.75 = 7,500 does not)', async () => {
    const h = createSalesHarness();
    const big = await mkDoc(h, 'INVOICE', [stockLine(h, '1', '5000')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    expect(big.grandTotal).toBe('5000.0000');
    const submittedBig = await h.salesService.submitDocument(h.adminCtx, big.id, {});
    expect(submittedBig.status).toBe('PENDING_APPROVAL');

    const small = await mkDoc(h, 'INVOICE', [stockLine(h, '1', '2000')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    const submittedSmall = await h.salesService.submitDocument(h.adminCtx, small.id, {});
    expect(submittedSmall.status).toBe('APPROVED');
  });

  it('m3: a reversal postingDate earlier than the original posting date is rejected 422; same/later is accepted', async () => {
    const h = createSalesHarness();
    const inv = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      docDate: '2026-05-10',
    });
    await postDoc(h, inv.id);

    await expect(
      h.salesService.reverseDocument(h.adminCtx, inv.id, {
        postingDate: '2026-05-09',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(stored(h, inv.id).status).toBe('POSTED');

    const rev = await h.salesService.reverseDocument(h.adminCtx, inv.id, {
      postingDate: '2026-05-10',
    });
    expect(rev.status).toBe('REVERSED');
  });

  it('m2: line and document amounts >= 1e15 (and quantities >= 1e13) are rejected 422 before reaching the DB', async () => {
    const h = createSalesHarness();
    await expect(
      mkDoc(h, 'INVOICE', [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '9999999999.000000',
          unitPrice: '999999999999.0000',
          discountAmount: '0.0000',
        } as TestLine,
      ]),
    ).rejects.toThrow(/exceeds the maximum supported monetary amount/);

    // two lines each just under 1e15 whose sum overflows numeric(19,4)
    const nearMax = {
      itemId: h.ids.serviceItemId,
      uomId: h.ids.uomHrId,
      qty: '1',
      unitPrice: '600000000000000.0000',
      discountAmount: '0.0000',
    } as TestLine;
    await expect(mkDoc(h, 'INVOICE', [nearMax, nearMax])).rejects.toThrow(
      UnprocessableEntityException,
    );

    // foreign-currency base conversion overflow
    await expect(
      mkDoc(h, 'INVOICE', [{ ...nearMax, unitPrice: '400000000000000.0000' }], {
        currencyCode: 'USD',
        exchangeRate: '3.750000',
      }),
    ).rejects.toThrow(/in base currency/);

    await expect(
      mkDoc(h, 'INVOICE', [
        {
          itemId: h.ids.serviceItemId,
          uomId: h.ids.uomHrId,
          qty: '10000000000000',
          unitPrice: '0.0000',
          discountAmount: '0.0000',
        } as TestLine,
      ]),
    ).rejects.toThrow(/maximum supported quantity/);
  });

  it('m6: the FX rounding plug is bounded; a document whose totals do not reconcile at its rate is rejected 422 instead of being plugged', async () => {
    const h = createSalesHarness();
    const inv = await mkDoc(h, 'INVOICE', [svcLine(h, '1', '100')], {
      currencyCode: 'USD',
      exchangeRate: '3.750000',
    });
    // simulate corrupted data: header total no longer equals the sum of its lines
    stored(h, inv.id).grandTotal = '200.0000';
    await h.salesService.submitDocument(h.adminCtx, inv.id, {});
    await expect(h.salesService.postDocument(h.adminCtx, inv.id, {})).rejects.toThrow(
      /exceeds the maximum allowed rounding drift/,
    );
    expect(stored(h, inv.id).status).toBe('APPROVED');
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
      docType: 'INVOICE',
      partnerId: '66666666-6666-4666-8666-666666666601',
      docDate: '2026-05-01',
    };
    const ok = createSalesDocumentBodySchema.safeParse({
      ...base,
      lines: Array.from({ length: 500 }, () => line),
    });
    expect(ok.success).toBe(true);
    const tooManyLines = createSalesDocumentBodySchema.safeParse({
      ...base,
      lines: Array.from({ length: 501 }, () => line),
    });
    expect(tooManyLines.success).toBe(false);

    const keys = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    expect(
      createSalesDocumentBodySchema.safeParse({
        ...base,
        lines: [line],
        customData: keys(100),
      }).success,
    ).toBe(true);
    expect(
      createSalesDocumentBodySchema.safeParse({
        ...base,
        lines: [line],
        customData: keys(101),
      }).success,
    ).toBe(false);
    expect(
      updateSalesDocumentSchema.safeParse({ customData: keys(101) }).success,
    ).toBe(false);
    expect(
      updateSalesDocumentSchema.safeParse({
        lines: Array.from({ length: 501 }, () => line),
      }).success,
    ).toBe(false);
  });
});
