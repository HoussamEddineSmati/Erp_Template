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
  branches,
  companies,
  currencies,
  customFieldDefinitions,
  documentSequences,
  items,
  journalEntries,
  journalEntryLines,
  partners,
  salesDocuments,
  stockBalances,
  stockLedgerEntries,
  warehouses,
  workflowDefinitions,
  workflowSteps,
} from '@erp/database';
import { hasPermission } from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import type { AuditService } from '../modules/core/audit/audit.service';
import { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import { SequenceService } from '../modules/core/sequences/sequences.service';
import { WorkflowService } from '../modules/core/workflow/workflow.service';
import type { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';
import { StockLedgerService } from '../modules/domains/inventory/stock-ledger.service';
import type { WarehousesService } from '../modules/domains/inventory/warehouses.service';
import type { MasterDataService } from '../modules/domains/master-data/master-data.service';
import { SampleVerticalController } from '../modules/verticals/sample-vertical/sample-vertical.controller';
import {
  completeJobOrderSchema,
  createJobOrderBodySchema,
  listJobOrdersQuerySchema,
  reverseJobOrderSchema,
} from '../modules/verticals/sample-vertical/sample-vertical.dto';
import {
  vSampleJobOrders,
  vSampleJobParts,
} from '../modules/verticals/sample-vertical/sample-vertical.schema';
import { SampleVerticalService } from '../modules/verticals/sample-vertical/sample-vertical.service';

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
      if (
        'name' in c &&
        typeof (c as { name: unknown }).name === 'string' &&
        'table' in c
      ) {
        colName = (c as { name: string }).name;
      } else if (
        'value' in c &&
        Array.isArray((c as { value: unknown }).value) &&
        !('encoder' in c)
      ) {
        const txt = (c as { value: string[] }).value.join('');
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
      const arrValues: unknown[] = [];
      for (const c of chunks) {
        if (Array.isArray(c)) {
          for (const item of c) {
            if (
              item &&
              typeof item === 'object' &&
              'encoder' in item &&
              'value' in item
            ) {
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

function createVerticalsHarness(opts?: {
  withRequiredCustomField?: boolean;
  fiscalPeriodOpen?: boolean;
  initialPartQty?: string;
  initialPartAvgCost?: string;
}) {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const foreignCompanyId = '99999999-9999-4999-8999-999999999999';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';

  const adminUserId = '44444444-4444-4444-8444-444444444441';
  const jeddahUserId = '44444444-4444-4444-8444-444444444442';
  const ownUserId = '44444444-4444-4444-8444-444444444499';

  const roleAdminId = '55555555-5555-4555-8555-555555555551';
  const roleBranchClerkId = '55555555-5555-4555-8555-555555555552';

  const custId = '66666666-6666-4666-8666-666666666601';
  const suppId = '66666666-6666-4666-8666-666666666602';

  const uomPcsId = '77777777-7777-4777-8777-777777777701';
  const itemSparePartId = '88888888-8888-4888-8888-888888888801';
  const itemServiceId = '88888888-8888-4888-8888-888888888802';

  const whRydId = '99999999-1111-4111-8111-111111111101';
  const whJedId = '99999999-2222-4222-8222-222222222202';

  const accArId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1120';
  const accInvId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1130';
  const accRevId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4110';
  const accCogsId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5110';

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
    {
      code: 'SAR',
      nameEn: 'Saudi Riyal',
      nameAr: 'ريال سعودي',
      decimalPlaces: 2,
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
  ];

  const warehouseRows = [
    {
      id: whRydId,
      companyId,
      branchId: branchRydId,
      code: 'WH-RYD',
      nameEn: 'Riyadh Main Warehouse',
      nameAr: 'مستودع الرياض',
      isActive: true,
    },
    {
      id: whJedId,
      companyId,
      branchId: branchJedId,
      code: 'WH-JED',
      nameEn: 'Jeddah Warehouse',
      nameAr: 'مستودع جدة',
      isActive: true,
    },
  ];

  const itemRows = [
    {
      id: itemSparePartId,
      companyId,
      sku: 'PART-001',
      nameEn: 'Compressor Valve',
      nameAr: 'صمام ضاغط',
      categoryId: 'cat-parts',
      baseUomId: uomPcsId,
      itemType: 'STOCK',
      allowNegativeStock: false,
      isActive: true,
    },
    {
      id: itemServiceId,
      companyId,
      sku: 'SRV-001',
      nameEn: 'Inspection Service',
      nameAr: 'خدمة فحص',
      categoryId: 'cat-srv',
      baseUomId: uomPcsId,
      itemType: 'SERVICE',
      allowNegativeStock: false,
      isActive: true,
    },
  ];

  const cfDefs: Array<Record<string, unknown>> = opts?.withRequiredCustomField
    ? [
        {
          id: 'cf-job-1',
          companyId,
          entityType: 'job_order',
          fieldKey: 'permit_no',
          fieldType: 'TEXT',
          labelEn: 'Permit Number',
          labelAr: 'رقم التصريح',
          isRequired: true,
          validationRules: {},
          sortOrder: 1,
          isActive: true,
        },
      ]
    : [];

  const wfDefs: Array<Record<string, unknown>> = [];
  const wfSteps: Array<Record<string, unknown>> = [];

  let seqRows: Array<Record<string, unknown>> = [
    {
      id: randomUUID(),
      companyId,
      branchId: branchRydId,
      docType: 'JE',
      fiscalYear: 2026,
      prefix: 'JE',
      nextNumber: 1,
      padding: 5,
      updatedAt: new Date(),
    },
    {
      id: randomUUID(),
      companyId,
      branchId: branchJedId,
      docType: 'JE',
      fiscalYear: 2026,
      prefix: 'JE',
      nextNumber: 1,
      padding: 5,
      updatedAt: new Date(),
    },
  ];

  const initialQty = opts?.initialPartQty ?? '5.000000';
  const initialAvgCost = opts?.initialPartAvgCost ?? '100.0000';
  const initialTotalVal = roundMoney(
    Number(initialQty) * Number(initialAvgCost),
  );

  let balances: Array<Record<string, unknown>> =
    Number(initialQty) > 0
      ? [
          {
            id: randomUUID(),
            companyId,
            warehouseId: whRydId,
            itemId: itemSparePartId,
            qtyOnHand: initialQty,
            avgUnitCost: initialAvgCost,
            totalValue: initialTotalVal,
            updatedAt: new Date(),
          },
        ]
      : [];

  let stockLedger: Array<Record<string, unknown>> = [];
  let jobOrders: Array<Record<string, unknown>> = [];
  let jobParts: Array<Record<string, unknown>> = [];
  let salesDocs: Array<Record<string, unknown>> = [];
  let jeEntries: Array<Record<string, unknown>> = [];
  let jeLines: Array<Record<string, unknown>> = [];
  let auditLogs: Array<Record<string, unknown>> = [];
  const fiscalPeriodOpen = opts?.fiscalPeriodOpen ?? true;

  const exec = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlTextAndParams(sqlQuery);

      if (text.includes('CREATE TABLE') || text.includes('CREATE UNIQUE INDEX') || text.includes('CREATE INDEX')) {
        return { rows: [] };
      }

      if (text.includes('FROM document_sequences') && text.includes('FOR UPDATE')) {
        const [cId, bId, dType, fy] = params as [string, string, string, number];
        const match = seqRows.find(
          (s) =>
            s.companyId === cId &&
            s.branchId === bId &&
            s.docType === dType &&
            s.fiscalYear === fy,
        );
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  prefix: match.prefix,
                  next_number: match.nextNumber,
                  padding: match.padding,
                },
              ]
            : [],
        };
      }

      if (text.includes('INSERT INTO stock_balances')) {
        const [cId, wId, iId] = params as [string, string, string];
        const exists = balances.find(
          (b) => b.companyId === cId && b.warehouseId === wId && b.itemId === iId,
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
          (b) => b.companyId === cId && b.warehouseId === wId && b.itemId === iId,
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

      if (text.includes('FROM stock_ledger_entries') && text.includes('FOR UPDATE')) {
        const [cId, vType, vId] = params as [string, string, string];
        const rows = stockLedger.filter(
          (e) =>
            e.companyId === cId &&
            e.voucherType === vType &&
            e.voucherId === vId,
        );
        return { rows: rows.map((r) => ({ id: r.id })) };
      }

      if (text.includes('FROM v_sample_job_orders') && text.includes('FOR UPDATE')) {
        const [jId, cId] = params as [string, string];
        const match = jobOrders.find((j) => j.id === jId && j.companyId === cId);
        return {
          rows: match
            ? [
                {
                  id: match.id,
                  company_id: match.companyId,
                  branch_id: match.branchId,
                  doc_number: match.docNumber,
                  partner_id: match.partnerId,
                  warehouse_id: match.warehouseId ?? null,
                  title_en: match.titleEn,
                  title_ar: match.titleAr,
                  scheduled_date: match.scheduledDate,
                  completion_date: match.completionDate ?? null,
                  status: match.status,
                  current_workflow_step: match.currentWorkflowStep ?? 0,
                  labor_fee: match.laborFee,
                  parts_cost: match.partsCost,
                  total_cost: match.totalCost,
                  journal_entry_id: match.journalEntryId ?? null,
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
          if (table === warehouses) return warehouseRows;
          if (table === items) return itemRows;
          if (table === customFieldDefinitions) return cfDefs;
          if (table === workflowDefinitions) return wfDefs;
          if (table === workflowSteps) return wfSteps;
          if (table === documentSequences) return seqRows;
          if (table === stockBalances) return balances;
          if (table === stockLedgerEntries) return stockLedger;
          if (table === vSampleJobOrders) return jobOrders;
          if (table === vSampleJobParts) return jobParts;
          if (table === salesDocuments) return salesDocs;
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

        const doInsert = (skipConflicts: boolean) => {
          for (const r of rowsToInsert) {
            const rec: Record<string, unknown> = {
              id: randomUUID(),
              createdAt: new Date(),
              updatedAt: new Date(),
              ...(r as Record<string, unknown>),
            };
            if (table === documentSequences) {
              const dup = seqRows.some(
                (s) =>
                  s.companyId === rec.companyId &&
                  s.branchId === rec.branchId &&
                  s.docType === rec.docType &&
                  s.fiscalYear === rec.fiscalYear,
              );
              if (dup) {
                if (skipConflicts) continue;
                throw new ConflictException('Duplicate document sequence');
              }
              seqRows.push(rec);
              inserted.push(rec);
            } else if (table === vSampleJobOrders) {
              jobOrders.push(rec);
              inserted.push(rec);
            } else if (table === vSampleJobParts) {
              jobParts.push(rec);
              inserted.push(rec);
            } else if (table === stockLedgerEntries) {
              stockLedger.push(rec);
              inserted.push(rec);
            } else if (table === journalEntries) {
              jeEntries.push(rec);
              inserted.push(rec);
            } else if (table === journalEntryLines) {
              jeLines.push(rec);
              inserted.push(rec);
            }
          }
          return inserted;
        };

        return {
          onConflictDoNothing: vi.fn(async () => doInsert(true)),
          returning: vi.fn(async () => doInsert(false)),
        };
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((patch: Record<string, unknown>) => ({
        where: vi.fn((whereNode: unknown) => {
          const predicates = extractPredicates(whereNode);
          const updated: Array<Record<string, unknown>> = [];
          const targetArr =
            table === documentSequences
              ? seqRows
              : table === vSampleJobOrders
                ? jobOrders
                : table === vSampleJobParts
                  ? jobParts
                  : table === stockBalances
                    ? balances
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
  };

  const mockDb = {
    ...exec,
    transaction: vi.fn(
      async (cb: (tx: ErpTransaction) => Promise<unknown>) => {
        const snapSeqRows = structuredClone(seqRows);
        const snapBalances = structuredClone(balances);
        const snapStockLedger = structuredClone(stockLedger);
        const snapJobOrders = structuredClone(jobOrders);
        const snapJobParts = structuredClone(jobParts);
        const snapJeEntries = structuredClone(jeEntries);
        const snapJeLines = structuredClone(jeLines);
        const snapAuditLogs = structuredClone(auditLogs);
        try {
          return await cb(exec as unknown as ErpTransaction);
        } catch (err) {
          seqRows = snapSeqRows;
          balances = snapBalances;
          stockLedger = snapStockLedger;
          jobOrders = snapJobOrders;
          jobParts = snapJobParts;
          jeEntries = snapJeEntries;
          jeLines = snapJeLines;
          auditLogs = snapAuditLogs;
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

  const sequenceService = new SequenceService(mockDb, auditService);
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
    getItemOrThrow: vi.fn(async (_tx: unknown, cId: string, itemId: string) => {
      const item = itemRows.find((r) => r.id === itemId && r.companyId === cId);
      if (!item) throw new NotFoundException('Item not found');
      return item;
    }),
    getCategoryAccounts: vi.fn(async () => ({
      inventoryAccountId: accInvId,
      cogsAccountId: accCogsId,
      revenueAccountId: accRevId,
    })),
    convertToBaseQty: vi.fn(
      async (
        _tx: unknown,
        input: { itemId: string; uomId?: string; qty: string | number; unitCost?: string | number },
      ) => {
        const item = itemRows.find((r) => r.id === input.itemId)!;
        return {
          baseUomId: item.baseUomId,
          baseQty: String(input.qty),
          baseUnitCost:
            input.unitCost !== undefined ? String(input.unitCost) : undefined,
          conversionFactor: '1.000000',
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
        if (!wh) throw new NotFoundException('Warehouse not found');
        return wh;
      },
    ),
  } as unknown as WarehousesService;

  const accountingConfigService = {
    resolveExchangeRate: vi.fn(async () => '1.000000'),
  } as unknown as AccountingConfigService;

  const stockLedgerService = new StockLedgerService(
    mockDb,
    masterDataService,
    warehousesService,
    orgService,
    sequenceService,
    auditService,
  );

  const postingEngineService = new PostingEngineService(
    mockDb,
    orgService,
    sequenceService,
    auditService,
    customFieldsService,
    accountingConfigService,
  );

  const service = new SampleVerticalService(
    mockDb,
    masterDataService,
    warehousesService,
    stockLedgerService,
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
    ipAddress: '127.0.0.1',
  };

  const jeddahCtx: RequestContextData = {
    userId: jeddahUserId,
    email: 'jeddah@erp.local',
    companyId,
    activeBranchId: branchJedId,
    branchId: branchJedId,
    allowedBranchIds: [branchJedId],
    roleIds: [roleBranchClerkId],
    roles: ['BRANCH_CLERK', 'SALES_USER'],
    permissions: [
      'sales:*:*',
      'master_data:partner:*',
      'master_data:item:read',
      'inventory:warehouse:read',
      'inventory:ledger:read',
    ],
    effectiveScope: 'BRANCH',
    dataScope: 'BRANCH',
    locale: 'en',
    correlationId: 'corr-jed',
    ipAddress: '127.0.0.1',
  };

  const ownCtx: RequestContextData = {
    userId: ownUserId,
    email: 'tech@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: [branchRydId],
    roleIds: [roleBranchClerkId],
    roles: ['FIELD_TECH'],
    permissions: [
      'verticals:job_order:read',
      'verticals:job_order:create',
      'verticals:job_order:complete',
      'verticals:job_order:reverse',
    ],
    effectiveScope: 'OWN',
    dataScope: 'OWN',
    locale: 'en',
    correlationId: 'corr-own',
    ipAddress: '127.0.0.1',
  };

  const foreignCtx: RequestContextData = {
    ...adminCtx,
    companyId: foreignCompanyId,
  };

  return {
    service,
    sequenceService,
    workflowService,
    mockDb,
    companyId,
    branchRydId,
    branchJedId,
    custId,
    suppId,
    whRydId,
    whJedId,
    uomPcsId,
    itemSparePartId,
    itemServiceId,
    adminCtx,
    jeddahCtx,
    ownCtx,
    foreignCtx,
    state: {
      get seqRows() {
        return seqRows;
      },
      get balances() {
        return balances;
      },
      get stockLedger() {
        return stockLedger;
      },
      get jobOrders() {
        return jobOrders;
      },
      get jobParts() {
        return jobParts;
      },
      get salesDocs() {
        return salesDocs;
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
    },
  };
}

function roundMoney(val: number): string {
  return val.toFixed(4);
}

describe('F22 — Verticals (60/40 Extension Slot) & SampleVerticalService', () => {
  it('exposes vertical controller routes & vertical-scoped permissions (blocking jeddah@erp.local, allowing ADMIN)', () => {
    const controllerPath = Reflect.getMetadata(
      PATH_METADATA,
      SampleVerticalController,
    );
    expect(controllerPath).toBe('verticals/sample/job-orders');

    const proto = SampleVerticalController.prototype;
    const routes: Array<{ method: keyof SampleVerticalController; perm: string; httpCode?: number }> = [
      { method: 'listJobOrders', perm: 'verticals:job_order:read' },
      { method: 'getJobOrderById', perm: 'verticals:job_order:read' },
      { method: 'createJobOrder', perm: 'verticals:job_order:create' },
      {
        method: 'completeJobOrder',
        perm: 'verticals:job_order:complete',
        httpCode: HttpStatus.OK,
      },
      {
        method: 'reverseJobOrder',
        perm: 'verticals:job_order:reverse',
        httpCode: HttpStatus.OK,
      },
    ];

    const jeddahPerms = ['sales:*:*', 'master_data:partner:*', 'inventory:ledger:read'];
    const adminPerms = ['*:*:*'];

    for (const r of routes) {
      const fn = proto[r.method] as Function;
      const perms = Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, fn) as string[];
      expect(perms).toEqual([r.perm]);
      expect(hasPermission(adminPerms, r.perm)).toBe(true);
      expect(hasPermission(jeddahPerms, r.perm)).toBe(false);
      if (r.httpCode !== undefined) {
        expect(Reflect.getMetadata(HTTP_CODE_METADATA, fn)).toBe(r.httpCode);
      }
    }
  });

  it('validates DTOs with ZodValidationPipe (rejects negative laborFee & blank titles, accepts empty {} on complete/reverse)', () => {
    const createPipe = new ZodValidationPipe(createJobOrderBodySchema);
    expect(() =>
      createPipe.transform(
        {
          partnerId: '66666666-6666-4666-8666-666666666601',
          titleEn: '',
          titleAr: '',
          scheduledDate: '2026-11-18',
          laborFee: '-10.0000',
        },
        { type: 'body' },
      ),
    ).toThrow(BadRequestException);

    const completePipe = new ZodValidationPipe(completeJobOrderSchema);
    expect(completePipe.transform(undefined, { type: 'body' })).toEqual({});
    expect(completePipe.transform({}, { type: 'body' })).toEqual({});
    expect(
      completePipe.transform(
        { completionDate: '2026-11-18' },
        { type: 'body' },
      ),
    ).toEqual({ completionDate: '2026-11-18' });

    const reversePipe = new ZodValidationPipe(reverseJobOrderSchema);
    expect(reversePipe.transform(undefined, { type: 'body' })).toEqual({});
    expect(reversePipe.transform({}, { type: 'body' })).toEqual({});

    const listPipe = new ZodValidationPipe(listJobOrdersQuerySchema);
    expect(listPipe.transform({}, { type: 'query' })).toEqual({
      page: 1,
      pageSize: 25,
    });
  });

  it('auto-ensures JOB sequence idempotently and formats JOB-RYD-2026-00001 while preserving strict nextValue', async () => {
    const h = createVerticalsHarness();
    await h.service.onModuleInit();

    const job1 = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Preventive Maintenance 1',
      titleAr: 'صيانة وقائية 1',
      scheduledDate: '2026-11-18',
      laborFee: '500.0000',
      customData: { siteCode: 'RIYADH-NORTH-01', technicianBadge: 'TECH-42' },
      parts: [],
    });

    const job2 = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Preventive Maintenance 2',
      titleAr: 'صيانة وقائية 2',
      scheduledDate: '2026-11-18',
      laborFee: '250.0000',
      customData: {},
      parts: [],
    });

    expect(job1.docNumber).toBe('JOB-RYD-2026-00001');
    expect(job2.docNumber).toBe('JOB-RYD-2026-00002');
    expect(job1.status).toBe('DRAFT');
    expect(job1.customData).toEqual({
      siteCode: 'RIYADH-NORTH-01',
      technicianBadge: 'TECH-42',
    });

    // Verify JOB_ORDER alias works when nextValue is called directly
    const aliasResult = await h.sequenceService.nextValue(
      h.mockDb as unknown as ErpTransaction,
      {
        companyId: h.companyId,
        branchId: h.branchRydId,
        docType: 'JOB_ORDER',
        date: '2026-11-18',
      },
    );
    expect(aliasResult.formattedNumber).toBe('JOB-RYD-2026-00003');
  });

  it('enforces registered required job_order custom fields while allowing unregistered keys', async () => {
    const h = createVerticalsHarness({ withRequiredCustomField: true });
    await h.service.onModuleInit();

    await expect(
      h.service.createJobOrder(h.adminCtx, {
        partnerId: h.custId,
        titleEn: 'Permit Job',
        titleAr: 'أمر عمل بتصريح',
        scheduledDate: '2026-11-18',
        laborFee: '300.0000',
        customData: { siteCode: 'RYD-01' },
        parts: [],
      }),
    ).rejects.toThrow(BadRequestException);

    const created = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Permit Job Valid',
      titleAr: 'أمر عمل بتصريح صحيح',
      scheduledDate: '2026-11-18',
      laborFee: '300.0000',
      customData: { permit_no: 'PRM-900', siteCode: 'RYD-01' },
      parts: [],
    });
    expect(created.customData).toEqual({
      permit_no: 'PRM-900',
      siteCode: 'RYD-01',
    });
  });

  it('completes a job order with spare parts (MWA stock deduction + balanced GL + audit) and reverses it cleanly', async () => {
    const h = createVerticalsHarness({
      initialPartQty: '5.000000',
      initialPartAvgCost: '100.0000',
    });
    await h.service.onModuleInit();

    const job = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      warehouseId: h.whRydId,
      titleEn: 'Replace Compressor Valve',
      titleAr: 'استبدال صمام الضاغط',
      scheduledDate: '2026-11-18',
      laborFee: '300.0000',
      customData: {},
      parts: [{ itemId: h.itemSparePartId, uomId: h.uomPcsId, qty: '2.000000' }],
    });

    const completed = await h.service.completeJobOrder(h.adminCtx, job.id, {
      completionDate: '2026-11-18',
    });

    expect(completed.status).toBe('POSTED');
    expect(completed.partsCost).toBe('200.0000');
    expect(completed.totalCost).toBe('500.0000');
    expect(completed.journalEntryId).toBeTruthy();
    expect(completed.parts[0]?.unitCost).toBe('100.0000');
    expect(completed.parts[0]?.totalCost).toBe('200.0000');

    // Stock balance reduced from 5 to 3
    expect(h.state.balances[0]?.qtyOnHand).toBe('3.000000');
    expect(h.state.balances[0]?.totalValue).toBe('300.0000');

    // Balanced GL entry (300 labor AR/Rev + 200 parts COGS/Inv = 500)
    const je = h.state.jeEntries.find((e) => e.id === completed.journalEntryId);
    expect(je?.status).toBe('POSTED');
    expect(je?.sourceModule).toBe('verticals');
    expect(je?.totalDebit).toBe('500.0000');
    expect(je?.totalCredit).toBe('500.0000');

    // Audit trail recorded CREATE + JE POST + COMPLETE
    expect(
      h.state.auditLogs.some(
        (a) => a.entityType === 'sample_job_order' && a.entityId === job.id && a.action === 'CREATE',
      ),
    ).toBe(true);
    expect(
      h.state.auditLogs.some(
        (a) => a.entityType === 'sample_job_order' && a.entityId === job.id && a.action === 'COMPLETE',
      ),
    ).toBe(true);

    // Reverse job order -> reverses GL + stock + sets REVERSED
    const reversed = await h.service.reverseJobOrder(h.adminCtx, job.id, {
      reason: 'Cancelled by customer',
    });
    expect(reversed.status).toBe('REVERSED');
    expect(je?.status).toBe('REVERSED');
    expect(h.state.balances[0]?.qtyOnHand).toBe('5.000000');
    expect(h.state.stockLedger.some((s) => s.isReversal === true)).toBe(true);

    // Double-reversal & post-reversal completion rejected with ConflictException
    await expect(
      h.service.reverseJobOrder(h.adminCtx, job.id, {}),
    ).rejects.toThrow(ConflictException);
    await expect(
      h.service.completeJobOrder(h.adminCtx, job.id, {}),
    ).rejects.toThrow(ConflictException);
  });

  it('M3: completing and reversing a job order with parts use ONE lock order: balances pre-locked -> counters -> journal (postEntry / reverseEntry) last', async () => {
    const h = createVerticalsHarness({
      initialPartQty: '5.000000',
      initialPartAvgCost: '100.0000',
    });
    await h.service.onModuleInit();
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
      const job = await h.service.createJobOrder(h.adminCtx, {
        partnerId: h.custId,
        warehouseId: h.whRydId,
        titleEn: 'Lock order',
        titleAr: 'ترتيب الأقفال',
        scheduledDate: '2026-11-18',
        laborFee: '300.0000',
        customData: {},
        parts: [{ itemId: h.itemSparePartId, uomId: h.uomPcsId, qty: '2.000000' }],
      });
      await h.service.completeJobOrder(h.adminCtx, job.id, { completionDate: '2026-11-18' });
      expect(timeline(['preLockBalances', spies[0]!], ['postEntry', spies[2]!])).toEqual([
        'preLockBalances',
        'postEntry',
      ]);
      spies.forEach((s) => s.mockClear());
      await h.service.reverseJobOrder(h.adminCtx, job.id, { reason: 'undo' });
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

  it('completes a laborFee-only job order without warehouseId and posts balanced AR/Revenue GL', async () => {
    const h = createVerticalsHarness();
    await h.service.onModuleInit();

    const job = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Inspection Service Only',
      titleAr: 'خدمة فحص فقط',
      scheduledDate: '2026-11-18',
      laborFee: '750.0000',
      customData: {},
      parts: [],
    });

    const completed = await h.service.completeJobOrder(h.adminCtx, job.id, {
      completionDate: '2026-11-18',
    });
    expect(completed.status).toBe('POSTED');
    expect(completed.journalEntryId).toBeTruthy();
    expect(completed.partsCost).toBe('0.0000');
    expect(completed.totalCost).toBe('750.0000');

    const je = h.state.jeEntries.find((e) => e.id === completed.journalEntryId);
    expect(je?.status).toBe('POSTED');
    expect(je?.totalDebit).toBe('750.0000');
    expect(je?.totalCredit).toBe('750.0000');
  });

  it('rolls back job order completion atomically when spare-part stock is insufficient', async () => {
    const h = createVerticalsHarness({
      initialPartQty: '1.000000',
      initialPartAvgCost: '100.0000',
    });
    await h.service.onModuleInit();

    const job = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      warehouseId: h.whRydId,
      titleEn: 'Insufficient Stock Job',
      titleAr: 'أمر عمل نقص مخزون',
      scheduledDate: '2026-11-18',
      laborFee: '250.0000',
      customData: {},
      parts: [{ itemId: h.itemSparePartId, uomId: h.uomPcsId, qty: '3.000000' }],
    });

    await expect(
      h.service.completeJobOrder(h.adminCtx, job.id, {
        completionDate: '2026-11-18',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    const fetched = await h.service.getJobOrderById(h.adminCtx, job.id);
    expect(fetched.status).toBe('DRAFT');
    expect(fetched.journalEntryId).toBeNull();
    expect(h.state.jeEntries).toHaveLength(0);
    expect(h.state.stockLedger).toHaveLength(0);
    expect(h.state.balances[0]?.qtyOnHand).toBe('1.000000');
  });

  it('executes SALES_INVOICE workflow hook safely for synthetic docIds, omitted projectRef, valid projectRef, and rejects blank projectRef', async () => {
    const h = createVerticalsHarness();
    await h.service.onModuleInit();
    // Registering again is idempotent
    h.service.registerWorkflowHooks();

    const tx = h.mockDb as unknown as ErpTransaction;

    // 1. Synthetic docId (e.g. f11-workflow.test.ts) -> no-op
    const synthRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: randomUUID(),
      currentStatus: 'APPROVED',
      action: 'POST',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(synthRes.nextStatus).toBe('POSTED');

    // 2. Sales invoice without projectRef -> passes normally without extra hook audit
    const plainInvId = randomUUID();
    h.state.salesDocs.push({
      id: plainInvId,
      companyId: h.companyId,
      branchId: h.branchRydId,
      customData: {},
    });
    const plainRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: plainInvId,
      currentStatus: 'APPROVED',
      action: 'POST',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(plainRes.nextStatus).toBe('POSTED');
    expect(
      h.state.auditLogs.some(
        (a) => a.entityType === 'sales_invoice_vertical_hook' && a.entityId === plainInvId,
      ),
    ).toBe(false);

    // 3. Sales invoice with valid projectRef -> passes & writes vertical hook audit log
    const projInvId = randomUUID();
    h.state.salesDocs.push({
      id: projInvId,
      companyId: h.companyId,
      branchId: h.branchRydId,
      customData: { projectRef: 'PRJ-2026-01' },
    });
    const projRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: projInvId,
      currentStatus: 'APPROVED',
      action: 'POST',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(projRes.nextStatus).toBe('POSTED');
    expect(
      h.state.auditLogs.some(
        (a) =>
          a.entityType === 'sales_invoice_vertical_hook' &&
          a.entityId === projInvId &&
          a.action === 'HOOK_POST',
      ),
    ).toBe(true);

    // 4. Sales invoice with blank projectRef -> rejected
    const badInvId = randomUUID();
    h.state.salesDocs.push({
      id: badInvId,
      companyId: h.companyId,
      branchId: h.branchRydId,
      customData: { projectRef: '   ' },
    });
    await expect(
      h.workflowService.transition(tx, {
        companyId: h.companyId,
        branchId: h.branchRydId,
        docType: 'SALES_INVOICE',
        docId: badInvId,
        currentStatus: 'APPROVED',
        action: 'POST',
        actorUserId: h.adminCtx.userId,
        actorRoleIds: h.adminCtx.roleIds,
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('allows REVERSE and REJECT on SALES_INVOICE linked to a REVERSED jobOrderId while still blocking forward transitions', async () => {
    const h = createVerticalsHarness();
    await h.service.onModuleInit();

    const job = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Linked Job Order',
      titleAr: 'أمر عمل مرتبط',
      scheduledDate: '2026-11-18',
      laborFee: '400.0000',
      customData: {},
      parts: [],
    });
    await h.service.completeJobOrder(h.adminCtx, job.id, {
      completionDate: '2026-11-18',
    });

    const tx = h.mockDb as unknown as ErpTransaction;

    // Post a SALES_INVOICE linked to the completed job order
    const postedInvId = randomUUID();
    h.state.salesDocs.push({
      id: postedInvId,
      companyId: h.companyId,
      branchId: h.branchRydId,
      customData: { jobOrderId: job.id },
    });
    const postRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: postedInvId,
      currentStatus: 'APPROVED',
      action: 'POST',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(postRes.nextStatus).toBe('POSTED');

    // Now reverse the linked job order
    const reversedJob = await h.service.reverseJobOrder(h.adminCtx, job.id, {
      reason: 'Job cancelled after invoicing',
    });
    expect(reversedJob.status).toBe('REVERSED');

    // 1. Reversing the posted SALES_INVOICE succeeds and emits HOOK_REVERSE audit
    const revInvRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: postedInvId,
      currentStatus: 'POSTED',
      action: 'REVERSE',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(revInvRes.nextStatus).toBe('REVERSED');
    expect(
      h.state.auditLogs.some(
        (a) =>
          a.entityType === 'sales_invoice_vertical_hook' &&
          a.entityId === postedInvId &&
          a.action === 'HOOK_REVERSE',
      ),
    ).toBe(true);

    // 2. Rejecting a PENDING_APPROVAL SALES_INVOICE linked to the REVERSED jobOrderId succeeds
    const pendingInvId = randomUUID();
    h.state.salesDocs.push({
      id: pendingInvId,
      companyId: h.companyId,
      branchId: h.branchRydId,
      customData: { jobOrderId: job.id },
    });
    const rejRes = await h.workflowService.transition(tx, {
      companyId: h.companyId,
      branchId: h.branchRydId,
      docType: 'SALES_INVOICE',
      docId: pendingInvId,
      currentStatus: 'PENDING_APPROVAL',
      action: 'REJECT',
      actorUserId: h.adminCtx.userId,
      actorRoleIds: h.adminCtx.roleIds,
    });
    expect(rejRes.nextStatus).toBe('DRAFT');

    // 3. Forward transitions (SUBMIT, APPROVE, POST) against a REVERSED jobOrderId still throw ConflictException
    const forwardCases: Array<{
      currentStatus: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED';
      action: 'SUBMIT' | 'APPROVE' | 'POST';
    }> = [
      { currentStatus: 'DRAFT', action: 'SUBMIT' },
      { currentStatus: 'PENDING_APPROVAL', action: 'APPROVE' },
      { currentStatus: 'APPROVED', action: 'POST' },
    ];
    for (const c of forwardCases) {
      await expect(
        h.workflowService.transition(tx, {
          companyId: h.companyId,
          branchId: h.branchRydId,
          docType: 'SALES_INVOICE',
          docId: pendingInvId,
          currentStatus: c.currentStatus,
          action: c.action,
          actorUserId: h.adminCtx.userId,
          actorRoleIds: h.adminCtx.roleIds,
        }),
      ).rejects.toThrow(ConflictException);
    }
  });

  it('enforces BRANCH, OWN, and cross-company tenant isolation on job orders', async () => {
    const h = createVerticalsHarness();
    await h.service.onModuleInit();

    const rydJob = await h.service.createJobOrder(h.adminCtx, {
      partnerId: h.custId,
      titleEn: 'Riyadh Job',
      titleAr: 'عمل الرياض',
      scheduledDate: '2026-11-18',
      laborFee: '200.0000',
      customData: {},
      parts: [],
    });

    // Cross-company read denied (NotFound because filtered by companyId)
    await expect(
      h.service.getJobOrderById(h.foreignCtx, rydJob.id),
    ).rejects.toThrow(NotFoundException);

    // Jeddah branch-scoped user cannot read Riyadh job order
    await expect(
      h.service.getJobOrderById(h.jeddahCtx, rydJob.id),
    ).rejects.toThrow(ForbiddenException);

    // OWN-scoped user cannot read admin's job order
    await expect(
      h.service.getJobOrderById(h.ownCtx, rydJob.id),
    ).rejects.toThrow(ForbiddenException);

    // OWN-scoped user CAN create and read their own job order in Riyadh
    const ownJob = await h.service.createJobOrder(h.ownCtx, {
      partnerId: h.custId,
      titleEn: 'Tech Own Job',
      titleAr: 'عمل الفني',
      scheduledDate: '2026-11-18',
      laborFee: '150.0000',
      customData: {},
      parts: [],
    });
    const ownList = await h.service.listJobOrders(h.ownCtx, {
      page: 1,
      pageSize: 25,
    });
    expect(ownList.items).toHaveLength(1);
    expect(ownList.items[0]?.id).toBe(ownJob.id);

    // Reversing a DRAFT job fails with ConflictException
    await expect(
      h.service.reverseJobOrder(h.ownCtx, ownJob.id, {}),
    ).rejects.toThrow(ConflictException);
  });
});
