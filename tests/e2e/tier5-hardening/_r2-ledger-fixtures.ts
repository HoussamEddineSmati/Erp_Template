import { expect } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  type SeededContext,
  createStockItem,
  extractArray,
  resolveSeededContext,
  submitApprovePostDoc,
} from '../tier4-scenarios/_scenario-helpers.js';

/** Shared, self-isolating fixtures for the Tier 5 / R2 ledger-core suites (BE-3). */
export const POSTING_DATE = '2026-11-29';

export interface LedgerFixture {
  client: ErpApiClient;
  ctx: SeededContext;
}

export async function loginAdminFixture(): Promise<LedgerFixture> {
  const client = new ErpApiClient();
  assertStatus(
    await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
    [200, 201],
    'Admin login',
  );
  const ctx = await resolveSeededContext(client);
  return { client, ctx };
}

export async function newStockItem(
  f: LedgerFixture,
  prefix: string,
  standardCost = '10.0000',
): Promise<string> {
  const item = await createStockItem(f.client, f.ctx, `ZZ-${runTag(prefix)}`, { standardCost });
  return item.id;
}

export interface AdjustmentResult {
  voucherId: string;
  voucherType: string;
  voucherNumber: string;
  journalEntryId: string | null;
  entries: Array<{ id: string; totalCost: string; qtyDelta: string }>;
}

export async function adjustStock(
  f: LedgerFixture,
  itemId: string,
  qtyDelta: string,
  unitCost?: string,
  postingDate = POSTING_DATE,
  warehouseId = f.ctx.whRydId,
): Promise<AdjustmentResult> {
  const res = await f.client.post('/inventory/adjustments', {
    warehouseId,
    postingDate,
    reason: `R2 ledger fixture ${runTag('ADJ')}`,
    lines: [{ itemId, uomId: f.ctx.uomPcsId, qtyDelta, ...(unitCost ? { unitCost } : {}) }],
  });
  assertStatus(res, [200, 201], `Stock adjustment ${qtyDelta}`);
  return unwrapData<AdjustmentResult>(res);
}

export async function stockBalance(
  f: LedgerFixture,
  itemId: string,
  warehouseId = f.ctx.whRydId,
): Promise<{ qtyOnHand: string; avgUnitCost: string; totalValue: string }> {
  const res = await f.client.get(
    `/inventory/balances?warehouseId=${encodeURIComponent(warehouseId)}&itemId=${encodeURIComponent(itemId)}`,
  );
  assertStatus(res, 200, 'Stock balance');
  const rows = extractArray<{ itemId: string; qtyOnHand: string; avgUnitCost: string; totalValue: string }>(res);
  const row = rows.find((r) => r.itemId === itemId);
  return row ?? { qtyOnHand: '0.000000', avgUnitCost: '0.0000', totalValue: '0.0000' };
}

/**
 * Partner codes are prefixed `ZZ-` so they sort AFTER the seeded CUST-001 / SUPP-001 / PART-001:
 * other suites resolve seeded partners from the first page of the (code-ordered) partner list and
 * must not be pushed off it by the partners created here.
 */
export async function createCustomerFixture(f: LedgerFixture, prefix: string): Promise<string> {
  const tag = `ZZ-${runTag(prefix)}`;
  const res = await f.client.post('/master-data/partners', {
    branchId: f.ctx.branchRydId,
    code: tag,
    partnerType: 'CUSTOMER',
    nameEn: `R2 Customer ${tag}`,
    nameAr: `عميل ${tag}`,
    creditLimit: '10000000.0000',
  });
  assertStatus(res, [200, 201], 'Create customer');
  return unwrapData<{ id: string }>(res).id;
}

export async function createSupplierFixture(f: LedgerFixture, prefix: string): Promise<string> {
  const tag = `ZZ-${runTag(prefix)}`;
  const res = await f.client.post('/master-data/partners', {
    branchId: f.ctx.branchRydId,
    code: tag,
    partnerType: 'SUPPLIER',
    nameEn: `R2 Supplier ${tag}`,
    nameAr: `مورد ${tag}`,
    creditLimit: '0.0000',
  });
  assertStatus(res, [200, 201], 'Create supplier');
  return unwrapData<{ id: string }>(res).id;
}

/** Creates, submits (+approves) and posts a sales document; returns the posted document. */
export async function postSalesDoc(
  f: LedgerFixture,
  body: Record<string, unknown>,
): Promise<{ id: string; docNumber: string; journalEntryId?: string; grandTotal: string; status: string }> {
  const createRes = await f.client.post('/sales/documents', {
    docDate: POSTING_DATE,
    branchId: f.ctx.branchRydId,
    ...body,
  });
  assertStatus(createRes, [200, 201], 'Create sales document');
  const created = unwrapData<{ id: string }>(createRes);
  return (await submitApprovePostDoc(f.client, '/sales/documents', created.id)) as {
    id: string;
    docNumber: string;
    journalEntryId?: string;
    grandTotal: string;
    status: string;
  };
}

export async function createUsdBankAccount(f: LedgerFixture, tag: string): Promise<string> {
  const accounts = extractArray<{ id: string; code: string }>(await f.client.get('/accounting/accounts'));
  const glBank = accounts.find((a) => a.code === '1112');
  if (!glBank) {
    throw new Error('Seeded GL account 1112 missing');
  }
  const res = await f.client.post('/treasury/bank-cash-accounts', {
    branchId: f.ctx.branchRydId,
    code: tag.slice(0, 30),
    nameEn: `USD Bank ${tag}`,
    nameAr: `بنك دولار ${tag}`,
    accountType: 'BANK',
    glAccountId: glBank.id,
    currencyCode: 'USD',
  });
  assertStatus(res, [200, 201], 'Create USD bank account');
  return unwrapData<{ id: string }>(res).id;
}

/** Ensures a USD->SAR rate exists on or before the date (idempotent: 409 when already present). */
export async function ensureUsdRate(f: LedgerFixture, rate = '3.750000', effectiveDate = '2026-01-01'): Promise<void> {
  const res = await f.client.post('/accounting/exchange-rates', {
    fromCurrency: 'USD',
    toCurrency: 'SAR',
    rate,
    effectiveDate,
  });
  assertStatus(res, [200, 201, 409], 'Ensure USD->SAR rate');
}

export function expectMoney(actual: unknown, expected: string): void {
  expect(Number(actual).toFixed(4)).toBe(Number(expected).toFixed(4));
}

export interface IsolatedFiscalYear {
  year: number;
  fiscalYearId: string;
  periods: Array<{ id: string; periodNumber: number; startDate: string; endDate: string; status: string }>;
}

/**
 * Creates a brand-new, never-used fiscal year (random year in 2200..2290, retried on overlap) so a
 * suite can close/lock periods and exhaust sequences without touching any other suite's data.
 */
export async function createIsolatedFiscalYear(f: LedgerFixture, tag: string): Promise<IsolatedFiscalYear> {
  const listRes = await f.client.get('/org/fiscal-years');
  assertStatus(listRes, 200, 'List fiscal years');
  const used = new Set<number>();
  for (const fy of unwrapData<Array<{ startDate?: string; endDate?: string }>>(listRes)) {
    const s = Number(String(fy.startDate ?? '').slice(0, 4));
    const e = Number(String(fy.endDate ?? '').slice(0, 4));
    for (let y = s; y <= e && Number.isFinite(y); y += 1) used.add(y);
  }
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const year = 2200 + Math.floor(Math.random() * 90);
    if (used.has(year)) continue;
    const res = await f.client.post('/org/fiscal-years', {
      code: `R2-${year}-${tag.slice(-4)}`,
      nameEn: `R2 isolated year ${year}`,
      nameAr: `سنة معزولة ${year}`,
      startDate: `${year}-01-01`,
      endDate: `${year}-12-31`,
      autoGenerateMonthlyPeriods: true,
    });
    if (res.status === 409) {
      used.add(year);
      continue;
    }
    assertStatus(res, [200, 201], 'Create isolated fiscal year');
    const fy = unwrapData<{ id: string; periods?: IsolatedFiscalYear['periods'] }>(res);
    const periodsRes = await f.client.get(`/org/fiscal-periods?fiscalYearId=${fy.id}`);
    assertStatus(periodsRes, 200, 'List isolated fiscal periods');
    return {
      year,
      fiscalYearId: fy.id,
      periods: unwrapData<IsolatedFiscalYear['periods']>(periodsRes),
    };
  }
  throw new Error('Could not allocate an isolated fiscal year');
}
