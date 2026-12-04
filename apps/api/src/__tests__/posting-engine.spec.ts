import {
  ConflictException,
  ForbiddenException,
  MethodNotAllowedException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  accounts,
  branches,
  companies,
  exchangeRates,
  journalEntries,
  journalEntryLines,
  partners,
} from '@erp/database';
import { CORE_PERMISSIONS } from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import { REQUIRED_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import type { AuditService } from '../modules/core/audit/audit.service';
import type { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { AccountingController } from '../modules/domains/accounting/accounting.controller';
import {
  MAX_JOURNAL_LINES,
  createManualJournalSchema,
} from '../modules/domains/accounting/accounting.dto';
import type { AccountingReportsService } from '../modules/domains/accounting/accounting-reports.service';
import type { AccountsService } from '../modules/domains/accounting/accounts.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';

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

function createPostingHarness(opts?: { fiscalPeriodOpen?: boolean }) {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const userId = '44444444-4444-4444-8444-444444444444';
  const cashAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1111';
  const arAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1120';
  const groupAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1100';
  const inactiveAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa9999';
  const revAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4110';
  const expAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5210';
  const custId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001';

  const accountRows = [
    {
      id: cashAccId,
      companyId,
      code: '1111',
      nameEn: 'Cash',
      accountType: 'ASSET',
      subType: 'CASH',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: arAccId,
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
      id: groupAccId,
      companyId,
      code: '1100',
      nameEn: 'Current Assets',
      accountType: 'ASSET',
      subType: null,
      isGroup: true,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
    {
      id: inactiveAccId,
      companyId,
      code: '9999',
      nameEn: 'Suspended Account',
      accountType: 'EXPENSE',
      subType: null,
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: false,
    },
    {
      id: revAccId,
      companyId,
      code: '4110',
      nameEn: 'Sales Revenue',
      accountType: 'REVENUE',
      subType: 'SALES',
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'CREDIT',
      isActive: true,
    },
    {
      id: expAccId,
      companyId,
      code: '5210',
      nameEn: 'Operating Expense',
      accountType: 'EXPENSE',
      subType: null,
      isGroup: false,
      requiresPartner: false,
      normalBalance: 'DEBIT',
      isActive: true,
    },
  ];

  const entries: Array<Record<string, unknown>> = [];
  const lines: Array<Record<string, unknown>> = [];
  let seqNum = 0;
  let lineSeq = 0;
  let periodOpen = opts?.fiscalPeriodOpen ?? true;

  const exec = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlTextAndParams(sqlQuery);
      if (text.includes('FOR UPDATE')) {
        const [entryId, cId] = params as [string, string];
        const match = entries.find(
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
    select: vi.fn(() => ({
      from: vi.fn((table: unknown) => ({
        where: vi.fn((whereNode: unknown) => {
          const vals = extractValues(whereNode);
          const resolve = async () => {
            if (table === companies) {
              return [{ id: companyId, baseCurrencyCode: 'SAR' }];
            }
            if (table === branches) {
              return [{ id: branchRydId, companyId, code: 'RYD' }];
            }
            if (table === exchangeRates) {
              const fromCur = vals[1];
              if (fromCur === 'USD') {
                return [{ rate: '3.750000' }];
              }
              return [];
            }
            if (table === accounts) {
              const ids = vals.filter((v) => v !== companyId);
              return accountRows.filter((a) => ids.includes(a.id));
            }
            if (table === partners) {
              const ids = vals.filter((v) => v !== companyId);
              return ids.includes(custId)
                ? [{ id: custId, companyId, code: 'CUST-001' }]
                : [];
            }
            if (table === journalEntryLines) {
              const entryId = vals[0];
              return lines.filter((l) => l.journalEntryId === entryId);
            }
            if (table === journalEntries) {
              const entryId = vals[0];
              return entries.filter((e) => e.id === entryId);
            }
            return [];
          };
          return Object.assign(resolve(), {
            limit: vi.fn(async () => resolve()),
            orderBy: vi.fn(() =>
              Object.assign(resolve(), {
                limit: async () => resolve(),
              }),
            ),
          });
        }),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn((vals: unknown) => ({
        returning: vi.fn(async () => {
          if (table === journalEntries) {
            const row = {
              reversedByEntryId: null,
              reversalOfEntryId: null,
              ...(vals as Record<string, unknown>),
            };
            entries.push(row);
            return [row];
          }
          if (table === journalEntryLines) {
            const arr = (vals as Array<Record<string, unknown>>).map((l) => {
              lineSeq += 1;
              return { id: `jel-${lineSeq}`, ...l };
            });
            lines.push(...arr);
            return arr;
          }
          return [];
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: Record<string, unknown>) => ({
        where: vi.fn(async (whereNode: unknown) => {
          const [id] = extractValues(whereNode) as [string];
          const target = entries.find((e) => e.id === id);
          if (target) {
            Object.assign(target, vals);
          }
          return [];
        }),
      })),
    })),
  };

  const mockDb = {
    ...exec,
    transaction: vi.fn(async (fn: (tx: ErpTransaction) => Promise<unknown>) =>
      fn(exec as unknown as ErpTransaction),
    ),
  } as unknown as ErpDatabase;

  const orgService = {
    requireOpenFiscalPeriod: vi.fn(async () => {
      if (!periodOpen) {
        throw new UnprocessableEntityException('Fiscal period is CLOSED');
      }
      return { id: 'fp-2026-11', code: '2026-11', status: 'OPEN' };
    }),
  } as unknown as OrgService;

  const sequenceCalls: string[] = [];
  const sequenceService = {
    ensureSequenceForDate: vi.fn(async (_tx: unknown, input: { docType: string; date: string }) => {
      sequenceCalls.push(`ensure:${input.docType}:${input.date}`);
    }),
    nextValue: vi.fn(async (_tx: unknown, input: { docType: string; date: string }) => {
      sequenceCalls.push(`next:${input.docType}:${input.date}`);
      seqNum += 1;
      return {
        formattedNumber: `JE-RYD-2026-${String(seqNum).padStart(5, '0')}`,
        fiscalYear: 2026,
        seqNumber: seqNum,
      };
    }),
  } as unknown as SequenceService;

  const auditLog = vi.fn(async () => ({}));
  const auditService = { log: auditLog } as unknown as AuditService;
  const validateCustomData = vi.fn(async (_tx, _c, _e, d) => d);
  const customFieldsService = {
    validateCustomData,
  } as unknown as CustomFieldsService;
  const configService = new AccountingConfigService(mockDb, auditService);

  const postingEngine = new PostingEngineService(
    mockDb,
    orgService,
    sequenceService,
    auditService,
    customFieldsService,
    configService,
  );

  return {
    postingEngine,
    mockTx: exec as unknown as ErpTransaction,
    entries,
    lines,
    auditLog,
    validateCustomData,
    sequenceService,
    sequenceCalls,
    db: mockDb,
    setPeriodOpen: (open: boolean) => {
      periodOpen = open;
    },
    getSeqNum: () => seqNum,
    ids: {
      companyId,
      branchRydId,
      userId,
      cashAccId,
      arAccId,
      groupAccId,
      inactiveAccId,
      revAccId,
      expAccId,
      custId,
    },
  };
}

describe('PostingEngineService (F18)', () => {
  it('Gate 1 & Gate 3: rejects <2 lines, dual debit+credit, zero line, and 0.0001 imbalance with 422', async () => {
    const { postingEngine, mockTx, ids } = createPostingHarness();

    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [{ accountId: ids.cashAccId, debit: '100.0000', credit: '0.0000' }],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, debit: '50.0000', credit: '50.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '0.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, debit: '100.0001', credit: '0.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('Gate 4, 5 & 6: rejects closed fiscal period (422) without consuming sequence, rejects group/inactive/foreign accounts, and enforces AR/AP partnerId', async () => {
    const { postingEngine, mockTx, setPeriodOpen, getSeqNum, ids } =
      createPostingHarness({ fiscalPeriodOpen: false });

    // Closed fiscal period -> 422, sequence NOT incremented
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-01-15',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, debit: '100.0000', credit: '0.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(getSeqNum()).toBe(0);

    setPeriodOpen(true);

    // Group account -> 422
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.groupAccId, debit: '100.0000', credit: '0.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Inactive account -> 422
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.inactiveAccId, debit: '100.0000', credit: '0.0000' },
          { accountId: ids.cashAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Foreign/missing account -> 404
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          {
            accountId: '99999999-9999-4999-8999-999999999999',
            debit: '100.0000',
            credit: '0.0000',
          },
          { accountId: ids.cashAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(NotFoundException);

    // AR control account without partnerId -> 422
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          {
            accountId: ids.arAccId,
            partnerId: null,
            debit: '100.0000',
            credit: '0.0000',
          },
          { accountId: ids.revAccId, debit: '0.0000', credit: '100.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('Gate 2 & Gate 7: converts multi-currency USD -> SAR @ 3.750000, auto-populates sourceDocId/sourceDocNumber, validates customData, and logs POST audit', async () => {
    const {
      postingEngine,
      mockTx,
      auditLog,
      validateCustomData,
      ids,
    } = createPostingHarness();

    const posted = await postingEngine.postEntry(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      postingDate: '2026-11-16',
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      memo: 'USD Expense',
      customData: { dept: 'OPS' },
      postedByUserId: ids.userId,
      lines: [
        {
          accountId: ids.expAccId,
          currencyCode: 'USD',
          // Omit exchangeRate to verify auto-resolution from exchange_rates (3.750000)
          debit: '100.0000',
          credit: '0.0000',
        },
        {
          accountId: ids.cashAccId,
          currencyCode: 'SAR',
          exchangeRate: '1.000000',
          debit: '0.0000',
          credit: '375.0000',
        },
      ],
    });

    expect(posted.status).toBe('POSTED');
    expect(posted.entryNumber).toBe('JE-RYD-2026-00001');
    expect(posted.sourceDocId).toBe(posted.id);
    expect(posted.sourceDocNumber).toBe('JE-RYD-2026-00001');
    expect(posted.totalDebit).toBe('375.0000');
    expect(posted.totalCredit).toBe('375.0000');
    expect(posted.lines[0]!.baseDebit).toBe('375.0000');
    expect(posted.lines[1]!.baseCredit).toBe('375.0000');
    expect(validateCustomData).toHaveBeenCalledWith(
      mockTx,
      ids.companyId,
      'journal_entry',
      { dept: 'OPS' },
    );
    expect(auditLog).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({
        entityType: 'JOURNAL_ENTRY',
        entityId: posted.id,
        action: 'POST',
      }),
    );
  });

  it('reverseEntry swaps lines, updates ONLY original status/reversedByEntryId, logs REVERSE audit, and rejects double-reversal (409)', async () => {
    const { postingEngine, mockTx, entries, lines, auditLog, getSeqNum, ids } =
      createPostingHarness();

    const orig = await postingEngine.postEntry(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      postingDate: '2026-11-16',
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      postedByUserId: ids.userId,
      lines: [
        {
          accountId: ids.arAccId,
          partnerId: ids.custId,
          debit: '250.0000',
          credit: '0.0000',
        },
        {
          accountId: ids.revAccId,
          debit: '0.0000',
          credit: '250.0000',
        },
      ],
    });

    const origLinesSnapshot = lines
      .filter((l) => l.journalEntryId === orig.id)
      .map((l) => ({ ...l }));

    const contra = await postingEngine.reverseEntry(mockTx, {
      companyId: ids.companyId,
      entryId: orig.id,
      actorUserId: ids.userId,
      reason: 'Duplicate posting',
    });

    expect(contra.status).toBe('POSTED');
    expect(contra.reversalOfEntryId).toBe(orig.id);
    expect(contra.lines[0]!.baseCredit).toBe('250.0000');
    expect(contra.lines[0]!.partnerId).toBe(ids.custId);
    expect(contra.lines[1]!.baseDebit).toBe('250.0000');

    const refreshedOrig = entries.find((e) => e.id === orig.id)!;
    expect(refreshedOrig.status).toBe('REVERSED');
    expect(refreshedOrig.reversedByEntryId).toBe(contra.id);

    // Original lines are completely untouched
    const origLinesAfter = lines.filter((l) => l.journalEntryId === orig.id);
    expect(origLinesAfter).toEqual(origLinesSnapshot);

    expect(auditLog).toHaveBeenCalledWith(
      mockTx,
      expect.objectContaining({
        entityType: 'JOURNAL_ENTRY',
        entityId: orig.id,
        action: 'REVERSE',
      }),
    );

    // Double reversal rejected with 409 ConflictException
    await expect(
      postingEngine.reverseEntry(mockTx, {
        companyId: ids.companyId,
        entryId: orig.id,
        actorUserId: ids.userId,
        reason: 'Second attempt',
      }),
    ).rejects.toThrow(ConflictException);

    // Reversing a contra-reversal entry itself is rejected with 409 without mutating state or sequence
    const entryCountBefore = entries.length;
    const seqBefore = getSeqNum();
    await expect(
      postingEngine.reverseEntry(mockTx, {
        companyId: ids.companyId,
        entryId: contra.id,
        actorUserId: ids.userId,
        reason: 'Reverse contra attempt',
      }),
    ).rejects.toThrow(ConflictException);
    expect(entries.length).toBe(entryCountBefore);
    expect(getSeqNum()).toBe(seqBefore);
  });

  it('m9: reverseEntry appends balanced base-currency correction lines to the contra and rejects unbalanced ones (422)', async () => {
    const { postingEngine, mockTx, entries, lines, ids } = createPostingHarness();
    const post = () =>
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, debit: '100.0000', credit: '0.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '100.0000' },
        ],
      });

    const bad = await post();
    await expect(
      postingEngine.reverseEntry(mockTx, {
        companyId: ids.companyId,
        entryId: bad.id,
        actorUserId: ids.userId,
        extraLines: [{ accountId: ids.cashAccId, debit: '0.0040', credit: '0.0000' }],
      }),
    ).rejects.toThrow(/unbalanced/);
    expect(entries.find((e) => e.id === bad.id)!.status).toBe('POSTED');

    const orig = await post();
    const contra = await postingEngine.reverseEntry(mockTx, {
      companyId: ids.companyId,
      entryId: orig.id,
      actorUserId: ids.userId,
      extraLines: [
        { accountId: ids.cashAccId, debit: '0.0000', credit: '0.0040' },
        { accountId: ids.expAccId, debit: '0.0040', credit: '0.0000' },
      ],
    });
    const contraLines = lines.filter((l) => l.journalEntryId === contra.id);
    expect(contraLines).toHaveLength(4);
    expect(contraLines.slice(2)).toEqual([
      expect.objectContaining({ accountId: ids.cashAccId, credit: '0.0040', baseCredit: '0.0040', lineNo: 3, currencyCode: 'SAR' }),
      expect.objectContaining({ accountId: ids.expAccId, debit: '0.0040', baseDebit: '0.0040', lineNo: 4 }),
    ]);
    // totals include the correction on both sides, so header == sum of lines
    expect(contra.totalDebit).toBe('100.0040');
    expect(contra.totalCredit).toBe('100.0040');
    expect(entries.find((e) => e.id === orig.id)!.status).toBe('REVERSED');
  });

  it('rejects PATCH/DELETE on immutable journals (405) and enforces RBAC permissions on AccountingController', () => {
    const ctrl = new AccountingController(
      {} as AccountsService,
      {} as AccountingConfigService,
      {} as PostingEngineService,
      {} as AccountingReportsService,
    );

    expect(() => ctrl.rejectJournalMutation()).toThrow(
      MethodNotAllowedException,
    );
    expect(() => ctrl.rejectJournalDeletion()).toThrow(
      MethodNotAllowedException,
    );

    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        AccountingController.prototype.createJournal,
      ),
    ).toEqual([
      CORE_PERMISSIONS.accounting.journalCreate,
      CORE_PERMISSIONS.accounting.journalPost,
    ]);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        AccountingController.prototype.reverseJournal,
      ),
    ).toEqual([CORE_PERMISSIONS.accounting.journalReverse]);
  });
});

describe('PostingEngineService hardening (Tier 5 / R2 ledger core)', () => {
  const baseCtx = (
    ids: { companyId: string; branchRydId: string; userId: string },
    permissions: string[],
  ): RequestContextData => ({
    userId: ids.userId,
    email: 'finance@erp.local',
    companyId: ids.companyId,
    activeBranchId: ids.branchRydId,
    branchId: ids.branchRydId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['FINANCE_MANAGER'],
    permissions,
    effectiveScope: 'COMPANY',
    dataScope: 'COMPANY',
    locale: 'en',
    correlationId: 'corr-r2',
  });

  it('M7: provisions the (branch, JE, year) counter before taking the gapless value on post and on reversal', async () => {
    const { postingEngine, mockTx, sequenceCalls, ids } = createPostingHarness();
    const orig = await postingEngine.postEntry(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      postingDate: '2027-01-05',
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      postedByUserId: ids.userId,
      lines: [
        { accountId: ids.cashAccId, debit: '10.0000', credit: '0.0000' },
        { accountId: ids.revAccId, debit: '0.0000', credit: '10.0000' },
      ],
    });
    await postingEngine.reverseEntry(mockTx, {
      companyId: ids.companyId,
      entryId: orig.id,
      actorUserId: ids.userId,
      postingDate: '2027-01-06',
    });
    expect(sequenceCalls).toEqual([
      'ensure:JE:2027-01-05',
      'next:JE:2027-01-05',
      'ensure:JE:2027-01-06',
      'next:JE:2027-01-06',
    ]);
  });

  it('m2: rejects line and total amounts that would overflow numeric(19,4) with 422 (no sequence consumed)', async () => {
    const { postingEngine, mockTx, getSeqNum, ids } = createPostingHarness();
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, debit: '1000000000000000.0000', credit: '0.0000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '1000000000000000.0000' },
        ],
      }),
    ).rejects.toThrow(/maximum supported value/);
    // base amount overflow through the exchange rate (USD 500T x 3.75 > 1e15)
    await expect(
      postingEngine.postEntry(mockTx, {
        companyId: ids.companyId,
        branchId: ids.branchRydId,
        postingDate: '2026-11-16',
        sourceModule: 'ACCOUNTING',
        sourceDocType: 'MANUAL_JOURNAL',
        postedByUserId: ids.userId,
        lines: [
          { accountId: ids.cashAccId, currencyCode: 'USD', debit: '500000000000000.0000', credit: '0.0000' },
          { accountId: ids.revAccId, currencyCode: 'USD', debit: '0.0000', credit: '500000000000000.0000' },
        ],
      }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(getSeqNum()).toBe(0);
  });

  it('m3: a reversal dated before the original posting date is rejected (422) without side effects', async () => {
    const { postingEngine, mockTx, entries, getSeqNum, ids } = createPostingHarness();
    const orig = await postingEngine.postEntry(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      postingDate: '2026-11-16',
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      postedByUserId: ids.userId,
      lines: [
        { accountId: ids.cashAccId, debit: '10.0000', credit: '0.0000' },
        { accountId: ids.revAccId, debit: '0.0000', credit: '10.0000' },
      ],
    });
    const seqBefore = getSeqNum();
    await expect(
      postingEngine.reverseEntry(mockTx, {
        companyId: ids.companyId,
        entryId: orig.id,
        actorUserId: ids.userId,
        postingDate: '2026-01-02',
      }),
    ).rejects.toThrow(/cannot precede the original posting date/);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.status).toBe('POSTED');
    expect(getSeqNum()).toBe(seqBefore);
    // same-day and later dates remain valid
    const contra = await postingEngine.reverseEntry(mockTx, {
      companyId: ids.companyId,
      entryId: orig.id,
      actorUserId: ids.userId,
      postingDate: '2026-11-16',
    });
    expect(contra.postingDate).toBe('2026-11-16');
  });

  it('m1: manual journals ignore client-supplied provenance and are stamped ACCOUNTING/MANUAL_JOURNAL', async () => {
    const { postingEngine, ids } = createPostingHarness();
    const ctx = baseCtx(ids, ['accounting:journal:create', 'accounting:journal:post']);
    const spoofed = {
      postingDate: '2026-11-16',
      sourceModule: 'sales',
      sourceDocType: 'SALES_INVOICE',
      sourceDocId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      sourceDocNumber: 'SINV-RYD-2026-00001',
      memo: 'spoof attempt',
      customData: {},
      lines: [
        { accountId: ids.cashAccId, debit: '10.0000', credit: '0.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
        { accountId: ids.revAccId, debit: '0.0000', credit: '10.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
      ],
    };
    const posted = await postingEngine.createManualJournal(ctx, spoofed);
    expect(posted.sourceModule).toBe('ACCOUNTING');
    expect(posted.sourceDocType).toBe('MANUAL_JOURNAL');
    expect(posted.sourceDocId).toBe(posted.id);
    expect(posted.sourceDocNumber).toBe(posted.entryNumber);
  });

  it('m1: the manual-journal DTO strips provenance and bounds lines/customData', async () => {
    const line = (accountId: string, debit: string, credit: string) => ({
      accountId,
      debit,
      credit,
    });
    const acc = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1111';
    const parsed = createManualJournalSchema.parse({
      postingDate: '2026-11-16',
      sourceModule: 'sales',
      sourceDocType: 'SALES_INVOICE',
      sourceDocId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      sourceDocNumber: 'X',
      lines: [line(acc, '1', '0'), line(acc, '0', '1')],
    });
    expect(parsed).not.toHaveProperty('sourceModule');
    expect(parsed).not.toHaveProperty('sourceDocType');
    expect(parsed).not.toHaveProperty('sourceDocId');
    expect(parsed).not.toHaveProperty('sourceDocNumber');

    const tooMany = Array.from({ length: MAX_JOURNAL_LINES + 1 }, (_, i) =>
      i % 2 === 0 ? line(acc, '1', '0') : line(acc, '0', '1'),
    );
    expect(
      createManualJournalSchema.safeParse({ postingDate: '2026-11-16', lines: tooMany })
        .success,
    ).toBe(false);
    const bigCustomData = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`k${i}`, i]),
    );
    expect(
      createManualJournalSchema.safeParse({
        postingDate: '2026-11-16',
        customData: bigCustomData,
        lines: [line(acc, '1', '0'), line(acc, '0', '1')],
      }).success,
    ).toBe(false);
  });

  it('m1: control accounts (AR/AP/Inventory/GRNI) need accounting:journal:post_control on manual journals', async () => {
    const { postingEngine, ids } = createPostingHarness();
    const lines = [
      { accountId: ids.arAccId, partnerId: ids.custId, debit: '777.0000', credit: '0.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
      { accountId: ids.revAccId, debit: '0.0000', credit: '777.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
    ];
    const dto = { postingDate: '2026-11-16', customData: {}, lines };

    const noControl = baseCtx(ids, ['accounting:journal:create', 'accounting:journal:post']);
    await expect(postingEngine.createManualJournal(noControl, dto)).rejects.toThrow(
      ForbiddenException,
    );
    // wildcard accounting:*:* includes post_control (FINANCE_MANAGER); explicit grant works too
    const withControl = baseCtx(ids, [CORE_PERMISSIONS.accounting.journalPostControl]);
    const posted = await postingEngine.createManualJournal(withControl, dto);
    expect(posted.totalDebit).toBe('777.0000');
    const admin = baseCtx(ids, ['*:*:*']);
    await expect(postingEngine.createManualJournal(admin, dto)).resolves.toBeDefined();

    // non-control accounts are unaffected
    await expect(
      postingEngine.createManualJournal(noControl, {
        postingDate: '2026-11-16',
        customData: {},
        lines: [
          { accountId: ids.cashAccId, debit: '5.0000', credit: '0.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
          { accountId: ids.revAccId, debit: '0.0000', credit: '5.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
        ],
      }),
    ).resolves.toBeDefined();
  });

  it('B2b: only manual journals can be reversed through the generic endpoint; document-owned entries get 409', async () => {
    const { postingEngine, mockTx, entries, ids } = createPostingHarness();
    const ctx = baseCtx(ids, ['*:*:*']);

    const invoiceJe = await postingEngine.postEntry(mockTx, {
      companyId: ids.companyId,
      branchId: ids.branchRydId,
      postingDate: '2026-11-16',
      sourceModule: 'sales',
      sourceDocType: 'SALES_INVOICE',
      sourceDocId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      sourceDocNumber: 'SINV-RYD-2026-00001',
      postedByUserId: ids.userId,
      lines: [
        { accountId: ids.arAccId, partnerId: ids.custId, debit: '115.0000', credit: '0.0000' },
        { accountId: ids.revAccId, debit: '0.0000', credit: '115.0000' },
      ],
    });
    await expect(
      postingEngine.reverseManualJournal(ctx, invoiceJe.id, {}),
    ).rejects.toThrow(/reverse it via the source document/);
    expect(entries.find((e) => e.id === invoiceJe.id)!.status).toBe('POSTED');
    expect(entries).toHaveLength(1);

    const manual = await postingEngine.createManualJournal(ctx, {
      postingDate: '2026-11-16',
      customData: {},
      lines: [
        { accountId: ids.cashAccId, debit: '5.0000', credit: '0.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
        { accountId: ids.revAccId, debit: '0.0000', credit: '5.0000', currencyCode: 'SAR', exchangeRate: '1.000000' },
      ],
    });
    const reversed = await postingEngine.reverseManualJournal(ctx, manual.id, {});
    expect(reversed.reversalOfEntryId).toBe(manual.id);
  });
});
