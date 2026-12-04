import {
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import { MIN_DATA_SCOPE_KEY } from '../common/guards/scope.guard';
import type { AuditService } from '../modules/core/audit/audit.service';
import { OrgController } from '../modules/core/org/org.controller';
import { OrgService } from '../modules/core/org/org.service';
import {
  STANDARD_DOC_TYPES,
  type SequenceService,
} from '../modules/core/sequences/sequences.service';

function makeSequenceStub() {
  return {
    ensureSequence: vi.fn(async () => undefined),
  } as unknown as SequenceService & {
    ensureSequence: ReturnType<typeof vi.fn>;
  };
}

/** Select-chain mock whose terminal `.limit()` is awaitable AND exposes `.for()` (row locking). */
function lockableLimit<T>(rows: () => T[], forSpy?: (strength: string) => void) {
  return vi.fn(() => {
    const result = Promise.resolve(rows());
    return Object.assign(result, {
      for: vi.fn(async (strength: string) => {
        forSpy?.(strength);
        return rows();
      }),
    });
  });
}

describe('OrgService (F9)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchId = '22222222-2222-4222-8222-222222222222';
  const userId = '44444444-4444-4444-8444-444444444444';

  const ctx: RequestContextData = {
    userId,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchId,
    branchId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-org',
  };

  it('requireOpenFiscalPeriod returns OPEN period and rejects CLOSED, LOCKED, or missing dates with 422', async () => {
    let returnedPeriod: Array<{ id: string; code: string; status: string }> = [];
    const forSpy = vi.fn();
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: lockableLimit(() => returnedPeriod, forSpy),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new OrgService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      makeSequenceStub(),
    );

    returnedPeriod = [{ id: 'p-open', code: '2026-11', status: 'OPEN' }];
    const open = await service.requireOpenFiscalPeriod(
      mockDb,
      companyId,
      '2026-11-29',
    );
    expect(open.code).toBe('2026-11');

    returnedPeriod = [{ id: 'p-closed', code: '2026-10', status: 'CLOSED' }];
    await expect(
      service.requireOpenFiscalPeriod(mockDb, companyId, '2026-10-15'),
    ).rejects.toThrow(UnprocessableEntityException);

    returnedPeriod = [{ id: 'p-locked', code: '2026-09', status: 'LOCKED' }];
    await expect(
      service.requireOpenFiscalPeriod(mockDb, companyId, '2026-09-15'),
    ).rejects.toThrow(UnprocessableEntityException);

    returnedPeriod = [];
    await expect(
      service.requireOpenFiscalPeriod(mockDb, companyId, '2099-01-01'),
    ).rejects.toThrow(UnprocessableEntityException);

    // R2 M6: the posting gate pins the period row FOR SHARE (conflicts with the FOR UPDATE a
    // close/lock takes), every time.
    expect(forSpy).toHaveBeenCalledTimes(4);
    expect(forSpy.mock.calls.every(([strength]) => strength === 'share')).toBe(
      true,
    );
  });

  it('resolveOpenFiscalPeriod (read-only endpoint) does not take a row lock', async () => {
    const forSpy = vi.fn();
    const limit = vi.fn(() =>
      Object.assign(
        Promise.resolve([{ id: 'p-open', code: '2026-11', status: 'OPEN' }]),
        { for: forSpy },
      ),
    );
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })),
      })),
    } as unknown as ErpDatabase;
    const service = new OrgService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      makeSequenceStub(),
    );
    const period = await service.resolveOpenFiscalPeriod(
      mockDb,
      companyId,
      '2026-11-29',
    );
    expect(period.code).toBe('2026-11');
    expect(forSpy).not.toHaveBeenCalled();
  });

  it('updateFiscalPeriodStatus re-reads the period FOR UPDATE inside its transaction (R2 M6)', async () => {
    const forSpy = vi.fn();
    const updateSet = vi.fn(() => ({
      where: vi.fn(() => ({
        returning: vi.fn(async () => [{ id: 'p-1', status: 'CLOSED' }]),
      })),
    }));
    const tx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: lockableLimit(
              () => [{ id: 'p-1', companyId, code: '2026-01', status: 'OPEN' }],
              forSpy,
            ),
          })),
        })),
      })),
      update: vi.fn(() => ({ set: updateSet })),
    };
    const mockDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    } as unknown as ErpDatabase;
    const audit = { log: vi.fn() };
    const service = new OrgService(
      mockDb,
      audit as unknown as AuditService,
      makeSequenceStub(),
    );

    const updated = await service.updateFiscalPeriodStatus(ctx, 'p-1', 'CLOSED');
    expect(updated).toMatchObject({ status: 'CLOSED' });
    expect(forSpy).toHaveBeenCalledWith('update');
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
  });

  it('rejects overlapping fiscal years with 409 Conflict and auto-generates 12 monthly periods', async () => {
    const insertedPeriods: unknown[] = [];

    const mockDbOverlap = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [{ id: 'fy-2026', code: 'FY2026' }]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const overlapSvc = new OrgService(
      mockDbOverlap,
      { log: vi.fn() } as unknown as AuditService,
      makeSequenceStub(),
    );

    await expect(
      overlapSvc.createFiscalYear(ctx, {
        code: 'FY-OVL',
        nameEn: 'Overlap',
        nameAr: 'متداخل',
        startDate: '2026-06-01',
        endDate: '2027-05-31',
        autoGenerateMonthlyPeriods: true,
      }),
    ).rejects.toThrow(ConflictException);

    const mockDbClean = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => []),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        let insertIdx = 0;
        const tx = {
          select: vi.fn(() => ({
            from: vi.fn(() => ({
              where: vi.fn(async () => [
                { id: branchId },
                { id: 'branch-jed' },
              ]),
            })),
          })),
          insert: vi.fn(() => ({
            values: vi.fn((vals: unknown) => {
              if (insertIdx++ === 0) {
                return {
                  returning: vi.fn(async () => [
                    {
                      id: 'fy-2027',
                      companyId,
                      code: 'FY2027',
                      startDate: '2027-01-01',
                      endDate: '2027-12-31',
                    },
                  ]),
                };
              }
              const arr = vals as unknown[];
              insertedPeriods.push(...arr);
              return {
                returning: vi.fn(async () => arr),
              };
            }),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const cleanSequences = makeSequenceStub();
    const cleanSvc = new OrgService(
      mockDbClean,
      { log: vi.fn() } as unknown as AuditService,
      cleanSequences,
    );

    const created = await cleanSvc.createFiscalYear(ctx, {
      code: 'FY2027',
      nameEn: 'Fiscal Year 2027',
      nameAr: 'السنة المالية 2027',
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      autoGenerateMonthlyPeriods: true,
    });

    expect(created.periods).toHaveLength(12);
    expect(insertedPeriods).toHaveLength(12);

    // R2 M7: every standard doc type is provisioned for every branch and the FY's calendar year.
    expect(cleanSequences.ensureSequence).toHaveBeenCalledTimes(
      STANDARD_DOC_TYPES.length * 2,
    );
    const provisioned = cleanSequences.ensureSequence.mock.calls.map((call) => {
      const input = call[1] as { branchId: string; docType: string; fiscalYear: number };
      return `${input.branchId}:${input.docType}:${input.fiscalYear}`;
    });
    for (const docType of STANDARD_DOC_TYPES) {
      expect(provisioned).toContain(`${branchId}:${docType}:2027`);
      expect(provisioned).toContain(`branch-jed:${docType}:2027`);
    }
    expect(STANDARD_DOC_TYPES).toContain('STKR');
  });

  it('prevents reopening a LOCKED fiscal period (422)', async () => {
    const tx = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: lockableLimit(() => [
              { id: 'p-1', companyId, code: '2026-01', status: 'LOCKED' },
            ]),
          })),
        })),
      })),
    };
    const mockDb = {
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    } as unknown as ErpDatabase;

    const service = new OrgService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      makeSequenceStub(),
    );

    await expect(
      service.updateFiscalPeriodStatus(ctx, 'p-1', 'OPEN'),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('requires ALL scope on createCompany and applies activeBranchId fallback on listBranches when allowedBranchIds is null', async () => {
    const minScope = Reflect.getMetadata(
      MIN_DATA_SCOPE_KEY,
      OrgController.prototype.createCompany,
    );
    expect(minScope).toBe('ALL');

    const selectMock = vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => [{ id: branchId, code: 'RYD' }]),
        })),
      })),
    }));
    const mockDb = { select: selectMock } as unknown as ErpDatabase;

    const service = new OrgService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      makeSequenceStub(),
    );

    const companyScopedCtx: RequestContextData = {
      ...ctx,
      effectiveScope: 'COMPANY',
      dataScope: 'COMPANY',
    };
    await expect(
      service.createCompany(companyScopedCtx, {
        code: 'COMP2',
        nameEn: 'Second Company',
        nameAr: 'الشركة الثانية',
        baseCurrencyCode: 'SAR',
        allowNegativeStock: false,
        settings: {},
      }),
    ).rejects.toThrow(ForbiddenException);

    // BRANCH scope with allowedBranchIds: null and activeBranchId: null -> returns [] without querying all company branches
    const branchNoIdsCtx: RequestContextData = {
      ...ctx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      allowedBranchIds: null,
      activeBranchId: null,
      branchId: null,
    };
    expect(await service.listBranches(branchNoIdsCtx)).toEqual([]);
    expect(selectMock).not.toHaveBeenCalled();

    // BRANCH scope with allowedBranchIds: null and activeBranchId set -> queries filtered by [activeBranchId]
    const branchFallbackCtx: RequestContextData = {
      ...ctx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      allowedBranchIds: null,
      activeBranchId: branchId,
      branchId,
    };
    const fallbackRows = await service.listBranches(branchFallbackCtx);
    expect(fallbackRows).toHaveLength(1);
    expect(selectMock).toHaveBeenCalledTimes(1);
  });

  it('createBranch provisions every standard doc type for each existing fiscal year (R2 M7)', async () => {
    const newBranch = { id: 'branch-new', companyId, code: 'DMM' };
    let dbSelects = 0;
    const tx = {
      insert: vi.fn(() => ({
        values: vi.fn(() => ({ returning: vi.fn(async () => [newBranch]) })),
      })),
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(async () => [
            { startDate: '2026-01-01', endDate: '2026-12-31' },
            { startDate: '2027-07-01', endDate: '2028-06-30' },
          ]),
        })),
      })),
    };
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              dbSelects += 1;
              // 1st lookup: company exists, 2nd: branch code is free
              return dbSelects === 1 ? [{ id: companyId }] : [];
            }),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    } as unknown as ErpDatabase;
    const sequences = makeSequenceStub();
    const service = new OrgService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      sequences,
    );

    await service.createBranch(ctx, {
      code: 'DMM',
      nameEn: 'Dammam',
      nameAr: 'الدمام',
      isHeadquarters: false,
    } as Parameters<OrgService['createBranch']>[1]);

    const years = new Set(
      sequences.ensureSequence.mock.calls.map(
        (call) => (call[1] as { fiscalYear: number }).fiscalYear,
      ),
    );
    expect([...years].sort()).toEqual([2026, 2027, 2028]);
    expect(sequences.ensureSequence).toHaveBeenCalledTimes(
      STANDARD_DOC_TYPES.length * 3,
    );
    expect(
      sequences.ensureSequence.mock.calls.every(
        (call) => (call[1] as { branchId: string }).branchId === 'branch-new',
      ),
    ).toBe(true);
  });
});
