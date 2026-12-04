import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  bankCashAccounts,
  companies,
  journalEntryLines,
  paymentEntries,
  purchaseDocuments,
  salesDocuments,
  stockBalances,
  warehouses,
} from '@erp/database';
import { CORE_PERMISSIONS } from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { dashboardSummaryQuerySchema } from '../modules/domains/dashboard/dashboard.dto';
import { DashboardService } from '../modules/domains/dashboard/dashboard.service';

const companyId = '11111111-1111-4111-8111-111111111111';
const branchId = '22222222-2222-4222-8222-222222222222';
const userId = '44444444-4444-4444-8444-444444444444';
const glId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa1112';

function makeCtx(
  permissions: string[],
  overrides: Partial<RequestContextData> = {},
): RequestContextData {
  return {
    userId,
    email: 'u@erp.local',
    companyId,
    activeBranchId: null,
    branchId: null,
    allowedBranchIds: null,
    roleIds: [],
    roles: [],
    permissions,
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-dash',
    ...overrides,
  };
}

interface CapturedQuery {
  table: unknown;
  calls: string[];
  where: unknown;
  fields?: unknown;
}

/** Chainable, awaitable drizzle select mock keyed by the `from` table. */
function makeDb(
  resolver: (q: CapturedQuery) => unknown[],
  captured: CapturedQuery[] = [],
): ErpDatabase {
  const build = (q: CapturedQuery): unknown => {
    const chain: Record<string, unknown> = {};
    for (const m of [
      'innerJoin',
      'leftJoin',
      'where',
      'orderBy',
      'groupBy',
      'limit',
    ]) {
      chain[m] = (...args: unknown[]) => {
        q.calls.push(m);
        if (m === 'where') {
          q.where = args[0];
        }
        return chain;
      };
    }
    chain.then = (
      resolve: (v: unknown) => unknown,
      reject: (e: unknown) => unknown,
    ) => Promise.resolve(resolver(q)).then(resolve, reject);
    return chain;
  };
  return {
    select: vi.fn((fields?: unknown) => ({
      from: vi.fn((table: unknown) => {
        const q: CapturedQuery = { table, calls: [], where: undefined, fields };
        captured.push(q);
        return build(q);
      }),
    })),
  } as unknown as ErpDatabase;
}

/** Flattens a drizzle SQL object into text (columns as "name") and bound params. */
function render(cond: unknown): { sql: string; params: unknown[] } {
  const out = { sql: '', params: [] as unknown[] };
  const walk = (chunk: unknown): void => {
    if (chunk === null || chunk === undefined) {
      return;
    }
    if (Array.isArray(chunk)) {
      chunk.forEach(walk);
      return;
    }
    if (typeof chunk === 'object') {
      const c = chunk as Record<string, unknown>;
      if (Array.isArray(c.queryChunks)) {
        c.queryChunks.forEach(walk);
        return;
      }
      if ('encoder' in c) {
        out.params.push(c.value);
        out.sql += '?';
        return;
      }
      if (
        Array.isArray(c.value) &&
        c.value.every((v) => typeof v === 'string')
      ) {
        out.sql += (c.value as string[]).join('');
        return;
      }
      if (typeof c.name === 'string' && 'table' in c) {
        out.sql += `"${c.name}"`;
        return;
      }
    }
    out.params.push(chunk);
    out.sql += '?';
  };
  walk(cond);
  return out;
}

const defaultResolver = (q: CapturedQuery): unknown[] => {
  if (q.table === companies) {
    return [{ baseCurrencyCode: 'SAR' }];
  }
  if (q.table === salesDocuments) {
    if (q.calls.includes('limit')) {
      return [
        {
          id: 's1',
          docType: 'INVOICE',
          docNumber: 'SINV-1',
          status: 'POSTED',
          docDate: '2026-12-01',
          partnerNameEn: 'Acme',
          partnerNameAr: 'أكمي',
          grandTotal: '115',
          currencyCode: 'SAR',
          createdAt: new Date('2026-12-01T10:00:00Z'),
        },
      ];
    }
    return [
      {
        draftCount: 2,
        pendingApprovalCount: 1,
        openInvoiceCount: 3,
        receivablesOutstanding: '1234.56789',
        postedMonthToDate: '500',
      },
    ];
  }
  if (q.table === purchaseDocuments) {
    if (q.calls.includes('limit')) {
      return [
        {
          id: 'p1',
          docType: 'BILL',
          docNumber: 'BILL-1',
          status: 'DRAFT',
          docDate: '2026-12-02',
          partnerNameEn: null,
          partnerNameAr: null,
          grandTotal: '50.5',
          currencyCode: 'USD',
          createdAt: new Date('2026-12-02T10:00:00Z'),
        },
      ];
    }
    return [
      {
        draftCount: 4,
        pendingApprovalCount: 0,
        openBillCount: 1,
        payablesOutstanding: '75.1',
        postedMonthToDate: null,
      },
    ];
  }
  if (q.table === paymentEntries) {
    if (q.calls.includes('limit')) {
      return [
        {
          id: 'pay1',
          docType: 'RECEIPT',
          docNumber: 'PAY-1',
          status: 'POSTED',
          docDate: '2026-12-03',
          partnerNameEn: 'Acme',
          partnerNameAr: 'أكمي',
          grandTotal: '10',
          currencyCode: 'SAR',
          createdAt: new Date('2026-12-03T10:00:00Z'),
        },
      ];
    }
    return [{ count: 5 }];
  }
  if (q.table === bankCashAccounts) {
    return [
      {
        id: 'bank1',
        code: 'BANK1',
        nameEn: 'Bank',
        nameAr: 'بنك',
        currencyCode: 'SAR',
        glAccountId: glId,
        normalBalance: 'DEBIT',
      },
    ];
  }
  if (q.table === journalEntryLines) {
    return [{ accountId: glId, debit: '1000.10', credit: '250.0500' }];
  }
  if (q.table === warehouses) {
    return [{ count: 2 }];
  }
  if (q.table === stockBalances) {
    return [{ itemsInStock: 7, stockValue: '99.99995' }];
  }
  return [];
};

describe('DashboardService.getSummary', () => {
  it('computes open receivables/payables net of paid and credited amounts', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    await svc.getSummary(makeCtx(['*:*:*']), { asOf: '2026-12-03' });

    const aggregates = (table: unknown): Record<string, unknown> => {
      const q = captured.find(
        (c) =>
          c.table === table &&
          typeof c.fields === 'object' &&
          c.fields !== null &&
          'draftCount' in c.fields,
      );
      expect(q).toBeDefined();
      return q?.fields as Record<string, unknown>;
    };
    const net =
      '"grand_total" - "paid_amount" - "credited_amount"';

    const sales = aggregates(salesDocuments);
    expect(render(sales.openInvoiceCount).sql).toContain(`${net} > 0`);
    expect(render(sales.receivablesOutstanding).sql).toContain(`(${net})`);
    expect(render(sales.receivablesOutstanding).sql).toContain(
      'FILTER (WHERE',
    );
    expect(render(sales.receivablesOutstanding).sql).toContain(`${net} > 0`);

    const purchasing = aggregates(purchaseDocuments);
    expect(render(purchasing.openBillCount).sql).toContain(`${net} > 0`);
    expect(render(purchasing.payablesOutstanding).sql).toContain(`(${net})`);
    expect(render(purchasing.payablesOutstanding).sql).toContain(`${net} > 0`);
  });

  it('returns every section with 4dp money strings and numeric counts for a full-access caller', async () => {
    const svc = new DashboardService(makeDb(defaultResolver));
    const res = await svc.getSummary(makeCtx(['*:*:*']), { asOf: '2026-12-03' });

    expect(res.asOf).toBe('2026-12-03');
    expect(res.companyId).toBe(companyId);
    expect(res.branchId).toBeNull();
    expect(res.baseCurrency).toBe('SAR');
    expect(res.sales).toEqual({
      draftCount: 2,
      pendingApprovalCount: 1,
      openInvoiceCount: 3,
      receivablesOutstanding: '1234.5679',
      postedMonthToDate: '500.0000',
    });
    expect(res.purchasing).toEqual({
      draftCount: 4,
      pendingApprovalCount: 0,
      openBillCount: 1,
      payablesOutstanding: '75.1000',
      postedMonthToDate: '0.0000',
    });
    expect(res.treasury).toEqual({
      pendingApprovalCount: 5,
      accounts: [
        {
          id: 'bank1',
          code: 'BANK1',
          nameEn: 'Bank',
          nameAr: 'بنك',
          currencyCode: 'SAR',
          balance: '750.0500',
          balanceCurrency: 'SAR',
        },
      ],
    });
    expect(res.inventory).toEqual({
      warehouseCount: 2,
      itemsInStockCount: 7,
      stockValue: '100.0000',
    });
    expect(typeof res.sales?.draftCount).toBe('number');

    // newest first across all kinds
    expect(res.recentDocuments.map((d) => d.kind)).toEqual([
      'PAYMENT',
      'PURCHASE',
      'SALES',
    ]);
    expect(res.recentDocuments[2]?.grandTotal).toBe('115.0000');
    expect(res.recentDocuments[1]?.partnerNameEn).toBeNull();
    expect(res.recentDocuments[0]).not.toHaveProperty('createdAtMs');
  });

  it('nulls sections the caller cannot read and never queries their tables', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    const res = await svc.getSummary(
      makeCtx([CORE_PERMISSIONS.sales.invoiceRead]),
      { asOf: '2026-12-03' },
    );

    expect(res.sales).not.toBeNull();
    expect(res.purchasing).toBeNull();
    expect(res.treasury).toBeNull();
    expect(res.inventory).toBeNull();
    expect(res.recentDocuments.map((d) => d.kind)).toEqual(['SALES']);
    const tables = captured.map((c) => c.table);
    expect(tables).not.toContain(purchaseDocuments);
    expect(tables).not.toContain(paymentEntries);
    expect(tables).not.toContain(bankCashAccounts);
    expect(tables).not.toContain(warehouses);
  });

  it('gates treasury and inventory independently', async () => {
    const svc = new DashboardService(makeDb(defaultResolver));
    const res = await svc.getSummary(
      makeCtx([
        CORE_PERMISSIONS.treasury.accountRead,
        CORE_PERMISSIONS.inventory.ledgerRead,
      ]),
      { asOf: '2026-12-03' },
    );
    expect(res.sales).toBeNull();
    expect(res.purchasing).toBeNull();
    expect(res.treasury?.pendingApprovalCount).toBe(0);
    expect(res.treasury?.accounts).toHaveLength(1);
    expect(res.inventory?.warehouseCount).toBe(0);
    expect(res.recentDocuments).toEqual([]);
  });

  it('applies the branchId filter and company filter when query.branchId is given', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    const res = await svc.getSummary(makeCtx(['*:*:*']), {
      asOf: '2026-12-03',
      branchId,
    });
    expect(res.branchId).toBe(branchId);

    const scoped = captured.filter((c) => c.table !== companies);
    expect(scoped.length).toBeGreaterThan(0);
    for (const q of scoped) {
      const { sql: text, params } = render(q.where);
      expect(text).toContain('"branch_id"');
      expect(params).toContain(branchId);
      expect(params).toContain(companyId);
    }
  });

  it('does not filter implicitly by activeBranchId', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    const res = await svc.getSummary(
      makeCtx(['*:*:*'], { activeBranchId: branchId, branchId }),
      { asOf: '2026-12-03' },
    );
    expect(res.branchId).toBeNull();
    for (const q of captured.filter((c) => c.table !== companies)) {
      expect(render(q.where).sql).not.toContain('"branch_id"');
    }
  });

  it('asserts branch access for query.branchId (403 when outside scope)', async () => {
    const svc = new DashboardService(makeDb(defaultResolver));
    await expect(
      svc.getSummary(
        makeCtx(['*:*:*'], {
          effectiveScope: 'BRANCH',
          allowedBranchIds: ['99999999-9999-4999-8999-999999999999'],
        }),
        { branchId },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('nulls treasury balance without accounting reportRead and skips journal query', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    const res = await svc.getSummary(
      makeCtx([CORE_PERMISSIONS.treasury.accountRead]),
      { asOf: '2026-12-03' },
    );
    expect(res.treasury?.accounts[0]?.balance).toBeNull();
    expect(res.treasury?.accounts[0]?.balanceCurrency).toBe('SAR');
    expect(captured.map((c) => c.table)).not.toContain(journalEntryLines);
  });

  it('returns balance with reportRead', async () => {
    const svc = new DashboardService(makeDb(defaultResolver));
    const res = await svc.getSummary(
      makeCtx([
        CORE_PERMISSIONS.treasury.accountRead,
        CORE_PERMISSIONS.accounting.reportRead,
      ]),
      { asOf: '2026-12-03' },
    );
    expect(res.treasury?.accounts[0]?.balance).toBe('750.0500');
    expect(res.treasury?.accounts[0]?.balanceCurrency).toBe('SAR');
  });

  it('nulls inventory ledger fields without ledgerRead and uses totalValue with it', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    const res = await svc.getSummary(
      makeCtx([CORE_PERMISSIONS.inventory.warehouseRead]),
      { asOf: '2026-12-03' },
    );
    expect(res.inventory).toEqual({
      warehouseCount: 2,
      itemsInStockCount: null,
      stockValue: null,
    });
    expect(captured.map((c) => c.table)).not.toContain(stockBalances);

    const captured2: CapturedQuery[] = [];
    const svc2 = new DashboardService(makeDb(defaultResolver, captured2));
    await svc2.getSummary(makeCtx([CORE_PERMISSIONS.inventory.ledgerRead]), {
      asOf: '2026-12-03',
    });
    expect(captured2.map((c) => c.table)).toContain(stockBalances);
    expect(captured2.map((c) => c.table)).not.toContain(warehouses);
  });

  it('restricts BRANCH-scoped callers to allowed branches', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    await svc.getSummary(
      makeCtx(['*:*:*'], {
        effectiveScope: 'BRANCH',
        allowedBranchIds: [branchId],
      }),
      { asOf: '2026-12-03' },
    );
    const sales = captured.find((c) => c.table === salesDocuments);
    expect(render(sales?.where).params).toContain(branchId);
  });

  it('bounds treasury balances by asOf using journal posting date', async () => {
    const captured: CapturedQuery[] = [];
    const svc = new DashboardService(makeDb(defaultResolver, captured));
    await svc.getSummary(
      makeCtx([
        CORE_PERMISSIONS.treasury.accountRead,
        CORE_PERMISSIONS.accounting.reportRead,
      ]),
      { asOf: '2026-06-30' },
    );
    const lines = captured.find((c) => c.table === journalEntryLines);
    const { sql: text, params } = render(lines?.where);
    expect(text).toContain('"posting_date" <=');
    expect(params).toContain('2026-06-30');
  });

  it('computes credit-normal balances with decimal math', async () => {
    const resolver = (q: CapturedQuery): unknown[] => {
      if (q.table === bankCashAccounts) {
        return [
          {
            id: 'b',
            code: 'C',
            nameEn: 'n',
            nameAr: 'ن',
            currencyCode: 'SAR',
            glAccountId: glId,
            normalBalance: 'CREDIT',
          },
        ];
      }
      if (q.table === journalEntryLines) {
        return [{ accountId: glId, debit: '0.1', credit: '0.3' }];
      }
      return defaultResolver(q);
    };
    const svc = new DashboardService(makeDb(resolver));
    const res = await svc.getSummary(
      makeCtx([
        CORE_PERMISSIONS.treasury.accountRead,
        CORE_PERMISSIONS.accounting.reportRead,
      ]),
      { asOf: '2026-12-03' },
    );
    expect(res.treasury?.accounts[0]?.balance).toBe('0.2000');
  });

  it('defaults asOf to today in UTC', async () => {
    const svc = new DashboardService(makeDb(defaultResolver));
    const res = await svc.getSummary(makeCtx(['*:*:*']), {});
    expect(res.asOf).toBe(new Date().toISOString().slice(0, 10));
  });
});

describe('dashboard summary query validation', () => {
  const pipe = new ZodValidationPipe(dashboardSummaryQuerySchema);
  const meta = { type: 'query' } as const;

  it('accepts a missing or valid asOf', () => {
    expect(pipe.transform({}, meta)).toEqual({});
    expect(pipe.transform({ asOf: '2026-02-28' }, meta)).toEqual({
      asOf: '2026-02-28',
    });
  });

  it('accepts a valid branchId and rejects a non-uuid with 400', () => {
    expect(pipe.transform({ branchId }, meta)).toEqual({ branchId });
    expect(() => pipe.transform({ branchId: 'nope' }, meta)).toThrow(
      BadRequestException,
    );
  });

  it.each(['2026-13-01', '2026-02-30', '03/12/2026', 'yesterday', ''])(
    'rejects bad asOf %j with 400',
    (asOf) => {
      expect(() => pipe.transform({ asOf }, meta)).toThrow(BadRequestException);
    },
  );
});
