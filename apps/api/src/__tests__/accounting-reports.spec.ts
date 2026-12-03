import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { accounts, journalEntries, journalEntryLines } from '@erp/database';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import type { AuditService } from '../modules/core/audit/audit.service';
import type { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import type { OrgService } from '../modules/core/org/org.service';
import type { SequenceService } from '../modules/core/sequences/sequences.service';
import type { AccountingConfigService } from '../modules/domains/accounting/accounting-config.service';
import { AccountingReportsService } from '../modules/domains/accounting/accounting-reports.service';
import { PostingEngineService } from '../modules/domains/accounting/posting-engine.service';

describe('AccountingReportsService & Scope Isolation (F18)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';
  const bankAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1112';
  const arAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1120';
  const apAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa2110';
  const revAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa4110';
  const expAccId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa5210';
  const bothPartnerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001';

  const adminCtx: RequestContextData = {
    userId,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-rep',
  };

  const accountCatalog = [
    {
      id: bankAccId,
      companyId,
      code: '1112',
      nameEn: 'Bank',
      nameAr: 'البنك',
      accountType: 'ASSET',
      normalBalance: 'DEBIT' as const,
      isGroup: false,
    },
    {
      id: arAccId,
      companyId,
      code: '1120',
      nameEn: 'Accounts Receivable',
      nameAr: 'الذمم المدينة',
      accountType: 'ASSET',
      normalBalance: 'DEBIT' as const,
      isGroup: false,
    },
    {
      id: apAccId,
      companyId,
      code: '2110',
      nameEn: 'Accounts Payable',
      nameAr: 'الذمم الدائنة',
      accountType: 'LIABILITY',
      normalBalance: 'CREDIT' as const,
      isGroup: false,
    },
    {
      id: revAccId,
      companyId,
      code: '4110',
      nameEn: 'Sales Revenue',
      nameAr: 'إيرادات المبيعات',
      accountType: 'REVENUE',
      normalBalance: 'CREDIT' as const,
      isGroup: false,
    },
    {
      id: expAccId,
      companyId,
      code: '5210',
      nameEn: 'Operating Expenses',
      nameAr: 'مصروفات تشغيلية',
      accountType: 'EXPENSE',
      normalBalance: 'DEBIT' as const,
      isGroup: false,
    },
  ];

  // Realistic dataset:
  // 1) Opening entry on 2026-04-30: Bill Dr 5210 2300 / Cr 2110 (AP, partner) 2300
  // 2) Period entry on 2026-05-10: Invoice Dr 1120 (AR, partner) 3450 / Cr 4110 3450
  // 3) Period entry on 2026-05-12: Payment Dr 2110 (AP, partner) 1000 / Cr 1112 1000
  // 4) Period entry on 2026-05-15: Receipt Dr 1112 1500 / Cr 1120 (AR, partner) 1500
  // 5) Reversed entry + contra entry on 2026-05-20: Dr 5210 500 / Cr 1112 500 AND contra Dr 1112 500 / Cr 5210 500
  const joinedDataset = [
    // Entry 1 (2026-04-30)
    {
      journalEntryId: 'je-1',
      entryNumber: 'JE-RYD-2026-00001',
      postingDate: '2026-04-30',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'PURCHASING',
      sourceDocType: 'SUPPLIER_BILL',
      sourceDocNumber: 'BILL-00001',
      memo: 'Supplier Bill',
      status: 'POSTED',
      lineNo: 1,
      accountId: expAccId,
      partnerId: null,
      description: 'Expense',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '2300.0000',
      credit: '0.0000',
      baseDebit: '2300.0000',
      baseCredit: '0.0000',
    },
    {
      journalEntryId: 'je-1',
      entryNumber: 'JE-RYD-2026-00001',
      postingDate: '2026-04-30',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'PURCHASING',
      sourceDocType: 'SUPPLIER_BILL',
      sourceDocNumber: 'BILL-00001',
      memo: 'Supplier Bill',
      status: 'POSTED',
      lineNo: 2,
      accountId: apAccId,
      partnerId: bothPartnerId,
      description: 'AP Control',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '2300.0000',
      baseDebit: '0.0000',
      baseCredit: '2300.0000',
    },
    // Entry 2 (2026-05-10)
    {
      journalEntryId: 'je-2',
      entryNumber: 'JE-RYD-2026-00002',
      postingDate: '2026-05-10',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'SALES',
      sourceDocType: 'SALES_INVOICE',
      sourceDocNumber: 'SINV-00001',
      memo: 'Sales Invoice',
      status: 'POSTED',
      lineNo: 1,
      accountId: arAccId,
      partnerId: bothPartnerId,
      description: 'AR Control',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '3450.0000',
      credit: '0.0000',
      baseDebit: '3450.0000',
      baseCredit: '0.0000',
    },
    {
      journalEntryId: 'je-2',
      entryNumber: 'JE-RYD-2026-00002',
      postingDate: '2026-05-10',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'SALES',
      sourceDocType: 'SALES_INVOICE',
      sourceDocNumber: 'SINV-00001',
      memo: 'Sales Invoice',
      status: 'POSTED',
      lineNo: 2,
      accountId: revAccId,
      partnerId: null,
      description: 'Revenue',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '3450.0000',
      baseDebit: '0.0000',
      baseCredit: '3450.0000',
    },
    // Entry 3 (2026-05-12)
    {
      journalEntryId: 'je-3',
      entryNumber: 'JE-RYD-2026-00003',
      postingDate: '2026-05-12',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'TREASURY',
      sourceDocType: 'PAYMENT',
      sourceDocNumber: 'PAY-00001',
      memo: 'AP Payment',
      status: 'POSTED',
      lineNo: 1,
      accountId: apAccId,
      partnerId: bothPartnerId,
      description: 'AP Pay',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '1000.0000',
      credit: '0.0000',
      baseDebit: '1000.0000',
      baseCredit: '0.0000',
    },
    {
      journalEntryId: 'je-3',
      entryNumber: 'JE-RYD-2026-00003',
      postingDate: '2026-05-12',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'TREASURY',
      sourceDocType: 'PAYMENT',
      sourceDocNumber: 'PAY-00001',
      memo: 'AP Payment',
      status: 'POSTED',
      lineNo: 2,
      accountId: bankAccId,
      partnerId: null,
      description: 'Bank Out',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '1000.0000',
      baseDebit: '0.0000',
      baseCredit: '1000.0000',
    },
    // Entry 4 (2026-05-15)
    {
      journalEntryId: 'je-4',
      entryNumber: 'JE-RYD-2026-00004',
      postingDate: '2026-05-15',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'TREASURY',
      sourceDocType: 'RECEIPT',
      sourceDocNumber: 'PAY-00002',
      memo: 'AR Receipt',
      status: 'POSTED',
      lineNo: 1,
      accountId: bankAccId,
      partnerId: null,
      description: 'Bank In',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '1500.0000',
      credit: '0.0000',
      baseDebit: '1500.0000',
      baseCredit: '0.0000',
    },
    {
      journalEntryId: 'je-4',
      entryNumber: 'JE-RYD-2026-00004',
      postingDate: '2026-05-15',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'TREASURY',
      sourceDocType: 'RECEIPT',
      sourceDocNumber: 'PAY-00002',
      memo: 'AR Receipt',
      status: 'POSTED',
      lineNo: 2,
      accountId: arAccId,
      partnerId: bothPartnerId,
      description: 'AR Receipt',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '1500.0000',
      baseDebit: '0.0000',
      baseCredit: '1500.0000',
    },
    // Entry 5 (REVERSED) & Entry 6 (CONTRA) on 2026-05-20
    {
      journalEntryId: 'je-5',
      entryNumber: 'JE-RYD-2026-00005',
      postingDate: '2026-05-20',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      sourceDocNumber: 'JE-RYD-2026-00005',
      memo: 'Original Reversed',
      status: 'REVERSED',
      lineNo: 1,
      accountId: expAccId,
      partnerId: null,
      description: 'Err',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '500.0000',
      credit: '0.0000',
      baseDebit: '500.0000',
      baseCredit: '0.0000',
    },
    {
      journalEntryId: 'je-5',
      entryNumber: 'JE-RYD-2026-00005',
      postingDate: '2026-05-20',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'MANUAL_JOURNAL',
      sourceDocNumber: 'JE-RYD-2026-00005',
      memo: 'Original Reversed',
      status: 'REVERSED',
      lineNo: 2,
      accountId: bankAccId,
      partnerId: null,
      description: 'Err',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '500.0000',
      baseDebit: '0.0000',
      baseCredit: '500.0000',
    },
    {
      journalEntryId: 'je-6',
      entryNumber: 'JE-RYD-2026-00006',
      postingDate: '2026-05-20',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'JOURNAL_REVERSAL',
      sourceDocNumber: 'JE-RYD-2026-00005',
      memo: 'Reversal of JE-RYD-2026-00005',
      status: 'POSTED',
      lineNo: 1,
      accountId: expAccId,
      partnerId: null,
      description: 'Reversal',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '0.0000',
      credit: '500.0000',
      baseDebit: '0.0000',
      baseCredit: '500.0000',
    },
    {
      journalEntryId: 'je-6',
      entryNumber: 'JE-RYD-2026-00006',
      postingDate: '2026-05-20',
      branchId: branchRydId,
      postedByUserId: userId,
      sourceModule: 'ACCOUNTING',
      sourceDocType: 'JOURNAL_REVERSAL',
      sourceDocNumber: 'JE-RYD-2026-00005',
      memo: 'Reversal of JE-RYD-2026-00005',
      status: 'POSTED',
      lineNo: 2,
      accountId: bankAccId,
      partnerId: null,
      description: 'Reversal',
      currencyCode: 'SAR',
      exchangeRate: '1.000000',
      debit: '500.0000',
      credit: '0.0000',
      baseDebit: '500.0000',
      baseCredit: '0.0000',
    },
  ];

  function createReportsDb(opts?: {
    dateFrom?: string;
    dateTo?: string;
    glAccountId?: string;
    glPartnerId?: string;
  }) {
    let glSelectStep = 0;

    return {
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => {
          const buildChain = (rowsResolver: () => Promise<unknown[]>) => ({
            innerJoin: vi.fn(() => ({
              where: vi.fn(() => {
                const promise = rowsResolver() as Promise<unknown[]> & {
                  orderBy: () => Promise<unknown[]>;
                };
                promise.orderBy = () => rowsResolver();
                return promise;
              }),
            })),
            where: vi.fn(() => ({
              orderBy: vi.fn(async () => rowsResolver()),
              limit: vi.fn(async () => rowsResolver()),
            })),
          });

          if (table === accounts) {
            return buildChain(async () => {
              if (opts?.glAccountId) {
                const acc = accountCatalog.find(
                  (a) => a.id === opts.glAccountId,
                );
                return acc ? [acc] : [];
              }
              return accountCatalog;
            });
          }

          if (table === journalEntryLines) {
            return buildChain(async () => {
              let filtered = joinedDataset;
              if (opts?.glAccountId) {
                glSelectStep += 1;
                filtered = filtered.filter(
                  (r) => r.accountId === opts.glAccountId,
                );
                if (opts.glPartnerId) {
                  filtered = filtered.filter(
                    (r) => r.partnerId === opts.glPartnerId,
                  );
                }
                if (opts.dateFrom && glSelectStep === 1) {
                  // Opening balance (< from)
                  return filtered.filter(
                    (r) => r.postingDate < opts.dateFrom!,
                  );
                }
                // Period lines
                if (opts.dateFrom) {
                  filtered = filtered.filter(
                    (r) => r.postingDate >= opts.dateFrom!,
                  );
                }
                if (opts.dateTo) {
                  filtered = filtered.filter(
                    (r) => r.postingDate <= opts.dateTo!,
                  );
                }
                return filtered;
              }

              if (opts?.dateFrom) {
                filtered = filtered.filter(
                  (r) => r.postingDate >= opts.dateFrom!,
                );
              }
              if (opts?.dateTo) {
                filtered = filtered.filter(
                  (r) => r.postingDate <= opts.dateTo!,
                );
              }
              return filtered;
            });
          }

          return buildChain(async () => []);
        }),
      })),
    } as unknown as ErpDatabase;
  }

  it('Trial Balance maintains exact totalDebit === totalCredit across posted and reversed+contra entries', async () => {
    const db = createReportsDb();
    const reports = new AccountingReportsService(db);

    const tb = await reports.getTrialBalance(adminCtx, {
      includeZeroBalances: false,
    });

    expect(tb.totalDebit).toBe('9250.0000');
    expect(tb.totalCredit).toBe('9250.0000');
    expect(tb.totalDebit).toBe(tb.totalCredit);

    const expRow = tb.rows.find((r) => r.code === '5210')!;
    // 2300 + 500 - 500 = 2300.0000 net debit
    expect(expRow.netBalance).toBe('2300.0000');

    const arRow = tb.rows.find((r) => r.code === '1120')!;
    expect(arRow.netBalance).toBe('1950.0000');

    const apRow = tb.rows.find((r) => r.code === '2110')!;
    expect(apRow.netBalance).toBe('1300.0000');
  });

  it('General Ledger isolates BOTH partner across AR (1120 DEBIT = 1950.0000) & AP (2110 CREDIT = 1300.0000) with opening/running balances', async () => {
    const arDb = createReportsDb({
      glAccountId: arAccId,
      glPartnerId: bothPartnerId,
      dateFrom: '2026-05-01',
      dateTo: '2026-05-31',
    });
    const arReports = new AccountingReportsService(arDb);
    const glAr = await arReports.getGeneralLedger(adminCtx, {
      accountId: arAccId,
      partnerId: bothPartnerId,
      from: '2026-05-01',
      to: '2026-05-31',
    });

    expect(glAr.openingBalance).toBe('0.0000');
    expect(glAr.totalDebit).toBe('3450.0000');
    expect(glAr.totalCredit).toBe('1500.0000');
    expect(glAr.closingBalance).toBe('1950.0000');
    expect(glAr.entries[0]!.runningBalance).toBe('3450.0000');
    expect(glAr.entries[1]!.runningBalance).toBe('1950.0000');

    // AP (CREDIT normalBalance) with opening balance from 2026-04-30 (2300.0000) minus 1000.0000 payment on 2026-05-12 = 1300.0000
    const apDb = createReportsDb({
      glAccountId: apAccId,
      glPartnerId: bothPartnerId,
      dateFrom: '2026-05-01',
      dateTo: '2026-05-31',
    });
    const apReports = new AccountingReportsService(apDb);
    const glAp = await apReports.getGeneralLedger(adminCtx, {
      accountId: apAccId,
      partnerId: bothPartnerId,
      from: '2026-05-01',
      to: '2026-05-31',
    });

    expect(glAp.openingBalance).toBe('2300.0000');
    expect(glAp.totalDebit).toBe('1000.0000');
    expect(glAp.totalCredit).toBe('0.0000');
    expect(glAp.closingBalance).toBe('1300.0000');
    expect(glAp.entries[0]!.runningBalance).toBe('1300.0000');
  });

  it('rejects missing/foreign account in General Ledger (404) and enforces BRANCH/OWN scope on reports and journals', async () => {
    const missingDb = createReportsDb({
      glAccountId: '99999999-9999-4999-8999-999999999999',
    });
    const missingReports = new AccountingReportsService(missingDb);
    await expect(
      missingReports.getGeneralLedger(adminCtx, {
        accountId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toThrow(NotFoundException);

    const jedCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      activeBranchId: branchJedId,
      branchId: branchJedId,
      allowedBranchIds: [branchJedId],
    };

    const reports = new AccountingReportsService(createReportsDb());
    await expect(
      reports.getTrialBalance(jedCtx, {
        branchId: branchRydId,
        includeZeroBalances: false,
      }),
    ).rejects.toThrow(ForbiddenException);

    const postingEngine = new PostingEngineService(
      {
        select: vi.fn(() => ({
          from: vi.fn(() => ({
            where: vi.fn(() => ({
              limit: vi.fn(async () => [
                {
                  id: 'je-ryd',
                  companyId,
                  branchId: branchRydId,
                  postedByUserId: userId,
                },
              ]),
            })),
          })),
        })),
      } as unknown as ErpDatabase,
      {} as OrgService,
      {} as SequenceService,
      {} as AuditService,
      {} as CustomFieldsService,
      {} as AccountingConfigService,
    );

    await expect(
      postingEngine.getJournalById(jedCtx, 'je-ryd'),
    ).rejects.toThrow(ForbiddenException);

    // BRANCH scope with empty allowedBranchIds returns empty list safely
    const emptyBranchCtx: RequestContextData = {
      ...jedCtx,
      activeBranchId: null,
      branchId: null,
      allowedBranchIds: [],
    };
    const emptyList = await postingEngine.listJournals(emptyBranchCtx, {
      page: 1,
      pageSize: 25,
    });
    expect(emptyList).toEqual({ items: [], total: 0, page: 1, pageSize: 25 });
  });
});
