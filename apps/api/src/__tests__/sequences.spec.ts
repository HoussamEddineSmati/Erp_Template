import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase, ErpTransaction } from '../common/db/drizzle.tokens';
import type { AuditService } from '../modules/core/audit/audit.service';
import { SequenceService } from '../modules/core/sequences/sequences.service';

interface MockSequenceRow {
  id: string;
  companyId: string;
  branchId: string;
  docType: string;
  fiscalYear: number;
  prefix: string;
  nextNumber: number;
  padding: number;
}

function createSequenceHarness(
  initialRows: MockSequenceRow[],
  branchList: Array<{ id: string; companyId: string; code: string }>,
) {
  const rows = initialRows.map((r) => ({ ...r }));
  const executedSqlStrings: string[] = [];

  function extractSqlTextAndParams(queryObj: unknown): {
    text: string;
    params: unknown[];
  } {
    const params: unknown[] = [];
    const chunks: string[] = [];

    function walk(node: unknown) {
      if (node === null || node === undefined) {
        return;
      }
      if (typeof node === 'string' || typeof node === 'number' || typeof node === 'boolean') {
        params.push(node);
        return;
      }
      if (Array.isArray(node)) {
        for (const item of node) {
          walk(item);
        }
        return;
      }
      if (typeof node === 'object') {
        const rec = node as {
          value?: unknown;
          queryChunks?: unknown[];
        };
        if (Array.isArray(rec.queryChunks)) {
          for (const c of rec.queryChunks) {
            walk(c);
          }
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

  let lastLockedId: string | null = null;

  const mockTx = {
    execute: vi.fn(async (sqlQuery: unknown) => {
      const { text, params } = extractSqlTextAndParams(sqlQuery);
      executedSqlStrings.push(text);
      const [companyId, branchId, docType, fiscalYear] = params as [
        string,
        string,
        string,
        number,
      ];
      const match = rows.find(
        (r) =>
          r.companyId === companyId &&
          r.branchId === branchId &&
          r.docType === docType &&
          r.fiscalYear === fiscalYear,
      );
      if (!match) {
        return { rows: [] };
      }
      lastLockedId = match.id;
      return {
        rows: [
          {
            id: match.id,
            prefix: match.prefix,
            next_number: match.nextNumber,
            padding: match.padding,
          },
        ],
      };
    }),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => {
            const lockedRow = rows.find((r) => r.id === lastLockedId);
            const b =
              branchList.find((br) => br.id === lockedRow?.branchId) ??
              branchList[0];
            return b ? [{ id: b.id, code: b.code }] : [];
          }),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((vals: { nextNumber: number }) => ({
        where: vi.fn(async () => {
          const target = rows.find((r) => r.id === lastLockedId);
          if (target) {
            target.nextNumber = vals.nextNumber;
          }
          return [];
        }),
      })),
    })),
  } as unknown as ErpTransaction;

  const mockDb = {} as ErpDatabase;
  const mockAudit = { log: vi.fn() } as unknown as AuditService;
  const service = new SequenceService(mockDb, mockAudit);

  return { service, mockTx, rows, executedSqlStrings };
}

describe('SequenceService (F10)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const rydId = '22222222-2222-4222-8222-222222222222';
  const jedId = '33333333-3333-4333-8333-333333333333';

  it('locks row with FOR UPDATE and formats gapless {PREFIX}-{BRANCH}-{YYYY}-{SEQ:5}', async () => {
    const { service, mockTx, rows, executedSqlStrings } = createSequenceHarness(
      [
        {
          id: 'seq-1',
          companyId,
          branchId: rydId,
          docType: 'SINV',
          fiscalYear: 2026,
          prefix: 'SINV',
          nextNumber: 1,
          padding: 5,
        },
      ],
      [{ id: rydId, companyId, code: 'RYD' }],
    );

    const first = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'SINV',
      date: '2026-11-29',
    });
    const second = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'SINV',
      date: '2026-11-30',
    });
    const third = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'SINV',
      date: '2026-12-01',
    });

    expect(first).toEqual({
      formattedNumber: 'SINV-RYD-2026-00001',
      fiscalYear: 2026,
      seqNumber: 1,
    });
    expect(second).toEqual({
      formattedNumber: 'SINV-RYD-2026-00002',
      fiscalYear: 2026,
      seqNumber: 2,
    });
    expect(third).toEqual({
      formattedNumber: 'SINV-RYD-2026-00003',
      fiscalYear: 2026,
      seqNumber: 3,
    });
    expect(rows[0]!.nextNumber).toBe(4);
    expect(executedSqlStrings[0]).toMatch(/FOR UPDATE/i);
  });

  it('supports canonical long-to-short docType alias fallback (SALES_INVOICE -> SINV)', async () => {
    const { service, mockTx } = createSequenceHarness(
      [
        {
          id: 'seq-sinv',
          companyId,
          branchId: rydId,
          docType: 'SINV',
          fiscalYear: 2026,
          prefix: 'SINV',
          nextNumber: 42,
          padding: 5,
        },
      ],
      [{ id: rydId, companyId, code: 'RYD' }],
    );

    const res = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'SALES_INVOICE',
      date: '2026-06-15',
    });

    expect(res).toEqual({
      formattedNumber: 'SINV-RYD-2026-00042',
      fiscalYear: 2026,
      seqNumber: 42,
    });
  });

  it('isolates counters across distinct branches and fiscal years', async () => {
    const { service, mockTx } = createSequenceHarness(
      [
        {
          id: 'seq-ryd-2026',
          companyId,
          branchId: rydId,
          docType: 'PO',
          fiscalYear: 2026,
          prefix: 'PO',
          nextNumber: 1,
          padding: 6,
        },
        {
          id: 'seq-ryd-2027',
          companyId,
          branchId: rydId,
          docType: 'PO',
          fiscalYear: 2027,
          prefix: 'PO',
          nextNumber: 1,
          padding: 6,
        },
        {
          id: 'seq-jed-2026',
          companyId,
          branchId: jedId,
          docType: 'PO',
          fiscalYear: 2026,
          prefix: 'PO',
          nextNumber: 10,
          padding: 5,
        },
      ],
      [
        { id: rydId, companyId, code: 'RYD' },
        { id: jedId, companyId, code: 'JED' },
      ],
    );

    const r26 = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'PO',
      date: '2026-11-29',
    });
    const r27 = await service.nextValue(mockTx, {
      companyId,
      branchId: rydId,
      docType: 'PO',
      date: '2027-01-01',
    });
    const jed26 = await service.nextValue(mockTx, {
      companyId,
      branchId: jedId,
      docType: 'PO',
      date: '2026-11-29',
    });

    expect(r26.formattedNumber).toBe('PO-RYD-2026-000001');
    expect(r27.formattedNumber).toBe('PO-RYD-2027-000001');
    expect(jed26.formattedNumber).toBe('PO-JED-2026-00010');
  });

  it('rejects unconfigured docType with NotFoundException (never auto-creates)', async () => {
    const { service, mockTx, rows } = createSequenceHarness(
      [],
      [{ id: rydId, companyId, code: 'RYD' }],
    );

    await expect(
      service.nextValue(mockTx, {
        companyId,
        branchId: rydId,
        docType: 'UNKNOWN_DOC_TYPE_XYZ',
        date: '2026-11-29',
      }),
    ).rejects.toThrow(NotFoundException);
    expect(rows).toHaveLength(0);
  });

  it('rejects invalid calendar date without advancing counter', async () => {
    const { service, mockTx, rows } = createSequenceHarness(
      [
        {
          id: 'seq-1',
          companyId,
          branchId: rydId,
          docType: 'JE',
          fiscalYear: 2026,
          prefix: 'JE',
          nextNumber: 5,
          padding: 5,
        },
      ],
      [{ id: rydId, companyId, code: 'RYD' }],
    );

    await expect(
      service.nextValue(mockTx, {
        companyId,
        branchId: rydId,
        docType: 'JE',
        date: '2026-02-30',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(rows[0]!.nextNumber).toBe(5);
  });

  it('enforces branch isolation on listSequences and createSequence under BRANCH scope', async () => {
    const branchScopedCtx: RequestContextData = {
      userId: '44444444-4444-4444-8444-444444444444',
      email: 'jeddah@erp.local',
      companyId,
      activeBranchId: jedId,
      branchId: jedId,
      allowedBranchIds: [jedId],
      roleIds: [],
      roles: ['SALES_USER'],
      permissions: ['sequences:sequence:read', 'sequences:sequence:manage'],
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      locale: 'en',
      correlationId: 'corr-seq-branch',
    };

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            orderBy: vi.fn(async () => [{ id: 'seq-jed', branchId: jedId }]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new SequenceService(mockDb, {
      log: vi.fn(),
    } as unknown as AuditService);

    await expect(
      service.listSequences(branchScopedCtx, rydId),
    ).rejects.toThrow(ForbiddenException);

    const allowedList = await service.listSequences(branchScopedCtx);
    expect(allowedList).toEqual([{ id: 'seq-jed', branchId: jedId }]);

    await expect(
      service.createSequence(branchScopedCtx, {
        branchId: rydId,
        docType: 'SINV',
        fiscalYear: 2027,
        prefix: 'SINV',
        nextNumber: 1,
        padding: 5,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});

describe('SequenceService provisioning (Tier 5 / R2 M7)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchId = '22222222-2222-4222-8222-222222222222';

  function makeExecutor(existing: boolean) {
    const onConflictDoNothing = vi.fn(async () => []);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));
    const limit = vi.fn(async () => (existing ? [{ id: 'seq-1' }] : []));
    const select = vi.fn(() => ({
      from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })),
    }));
    const service = new SequenceService({} as ErpDatabase, {
      log: vi.fn(),
    } as unknown as AuditService);
    return { service, tx: { select, insert } as unknown as ErpTransaction, insert, values, select };
  }

  it('ensureSequence probes without locking and does NOT insert when the counter exists (no wait on in-flight counter updates)', async () => {
    const { service, tx, insert, select } = makeExecutor(true);
    await service.ensureSequence(tx, {
      companyId,
      branchId,
      docType: 'stkr',
      fiscalYear: 2027,
    });
    expect(select).toHaveBeenCalledTimes(1);
    expect(insert).not.toHaveBeenCalled();
  });

  it('ensureSequence inserts a missing counter with the upper-cased docType as default prefix, starting at 1', async () => {
    const { service, tx, values } = makeExecutor(false);
    await service.ensureSequence(tx, {
      companyId,
      branchId,
      docType: 'stkr',
      fiscalYear: 2027,
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({
        companyId,
        branchId,
        docType: 'STKR',
        fiscalYear: 2027,
        prefix: 'STKR',
        nextNumber: 1,
        padding: 5,
      }),
    );
  });

  it('ensureSequenceForDate derives the calendar year from the posting date and rejects malformed dates', async () => {
    const { service, tx, values } = makeExecutor(false);
    await service.ensureSequenceForDate(tx, {
      companyId,
      branchId,
      docType: 'JE',
      date: '2028-02-29',
    });
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ docType: 'JE', fiscalYear: 2028 }),
    );
    await expect(
      service.ensureSequenceForDate(tx, {
        companyId,
        branchId,
        docType: 'JE',
        date: '29/02/2028',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
