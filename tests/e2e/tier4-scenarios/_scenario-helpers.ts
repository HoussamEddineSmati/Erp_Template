import { expect } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { DATABASE_URL, type PgClientInstance, loadPgModule } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';

export type PgClientLike = PgClientInstance;

export async function withPgClient<T>(fn: (pg: PgClientLike) => Promise<T>): Promise<T> {
  const { Client } = await loadPgModule();
  const client = new Client({ connectionString: DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function extractArray<T = Record<string, unknown>>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) {
      return obj.items as T[];
    }
    if (Array.isArray(obj.rows)) {
      return obj.rows as T[];
    }
    if (Array.isArray(obj.records)) {
      return obj.records as T[];
    }
    if (Array.isArray(obj.documents)) {
      return obj.documents as T[];
    }
    if (Array.isArray(obj.entries)) {
      return obj.entries as T[];
    }
    if (Array.isArray(obj.payments)) {
      return obj.payments as T[];
    }
    if (Array.isArray(obj.balances)) {
      return obj.balances as T[];
    }
  }
  return [];
}

export async function requestWithFallback<T = unknown>(
  client: ErpApiClient,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  candidates: readonly string[],
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<ApiResponse<T>> {
  let lastRes: ApiResponse<T> | null = null;
  for (const route of candidates) {
    const res = await client.request<T>(method, route, body, extraHeaders);
    lastRes = res;
    if (res.status !== 404) {
      return res;
    }
  }
  throw new Error(
    `All candidate routes returned 404 for ${method} [${candidates.join(', ')}] (last status=${lastRes?.status ?? 'none'})`,
  );
}

export interface SeededContext {
  companyId: string;
  branchRydId: string;
  branchJedId: string;
  whRydId: string;
  whJedId: string;
  uomPcsId: string;
  uomBoxId: string;
  uomHrId: string;
  vat15Id: string;
  vat0Id: string;
  customerId: string;
  supplierId: string;
  bothPartnerId: string;
  bankRydId: string;
  cashRydId: string;
  cashJedId: string;
  catGenId?: string;
}

function findByField(
  rows: Array<Record<string, unknown>>,
  field: string,
  expected: string,
  label: string,
): Record<string, unknown> {
  const found = rows.find((r) => r[field] === expected);
  if (!found || typeof found.id !== 'string') {
    throw new Error(`Unable to resolve seeded ${label} (${field}=${expected})`);
  }
  return found;
}

export async function resolveSeededContext(client: ErpApiClient): Promise<SeededContext> {
  const ctxCompanyId = client.getContext().companyId;
  let companyId = ctxCompanyId ?? '';
  if (!companyId) {
    const compRes = await requestWithFallback(client, 'GET', ['/org/companies']);
    assertStatus(compRes, 200, 'Resolve companies');
    const companies = extractArray<Record<string, unknown>>(compRes);
    const alnoor = findByField(companies, 'code', 'ALNOOR', 'company ALNOOR');
    companyId = String(alnoor.id);
    client.setScope({ companyId });
  }

  const [branchesRes, whRes, uomsRes, taxRes, partnersRes, bankRes] = await Promise.all([
    requestWithFallback(client, 'GET', ['/org/branches']),
    requestWithFallback(client, 'GET', ['/inventory/warehouses']),
    requestWithFallback(client, 'GET', ['/master-data/uoms']),
    requestWithFallback(client, 'GET', ['/accounting/tax-rates']),
    requestWithFallback(client, 'GET', ['/master-data/partners']),
    requestWithFallback(client, 'GET', ['/treasury/accounts', '/treasury/bank-cash-accounts']),
  ]);

  assertStatus(branchesRes, 200, 'Resolve branches');
  assertStatus(whRes, 200, 'Resolve warehouses');
  assertStatus(uomsRes, 200, 'Resolve UoMs');
  assertStatus(taxRes, 200, 'Resolve tax rates');
  assertStatus(partnersRes, 200, 'Resolve partners');
  assertStatus(bankRes, 200, 'Resolve bank/cash accounts');

  const branches = extractArray(branchesRes);
  const warehouses = extractArray(whRes);
  const uoms = extractArray(uomsRes);
  const taxes = extractArray(taxRes);
  const partners = extractArray(partnersRes);
  const banks = extractArray(bankRes);

  let catGenId: string | undefined;
  const catRes = await client.get('/master-data/categories');
  if (catRes.ok) {
    const cats = extractArray(catRes);
    const foundCat = cats.find((c) => c.code === 'CAT-GEN');
    if (foundCat && typeof foundCat.id === 'string') {
      catGenId = foundCat.id;
    }
  }

  return {
    companyId,
    branchRydId: String(findByField(branches, 'code', 'RYD', 'branch RYD').id),
    branchJedId: String(findByField(branches, 'code', 'JED', 'branch JED').id),
    whRydId: String(findByField(warehouses, 'code', 'WH-RYD', 'warehouse WH-RYD').id),
    whJedId: String(findByField(warehouses, 'code', 'WH-JED', 'warehouse WH-JED').id),
    uomPcsId: String(findByField(uoms, 'code', 'PCS', 'UoM PCS').id),
    uomBoxId: String(findByField(uoms, 'code', 'BOX', 'UoM BOX').id),
    uomHrId: String(findByField(uoms, 'code', 'HR', 'UoM HR').id),
    vat15Id: String(findByField(taxes, 'code', 'VAT15', 'tax VAT15').id),
    vat0Id: String(findByField(taxes, 'code', 'VAT0', 'tax VAT0').id),
    customerId: String(findByField(partners, 'code', 'CUST-001', 'partner CUST-001').id),
    supplierId: String(findByField(partners, 'code', 'SUPP-001', 'partner SUPP-001').id),
    bothPartnerId: String(findByField(partners, 'code', 'PART-001', 'partner PART-001').id),
    bankRydId: String(findByField(banks, 'code', 'BANK-RYD', 'bank BANK-RYD').id),
    cashRydId: String(findByField(banks, 'code', 'CASH-RYD', 'cash CASH-RYD').id),
    cashJedId: String(findByField(banks, 'code', 'CASH-JED', 'cash CASH-JED').id),
    catGenId,
  };
}

export async function resolveAccountByCode(
  client: ErpApiClient,
  code: string,
): Promise<{ id: string; code: string; requiresPartner?: boolean; isGroup?: boolean }> {
  const res = await requestWithFallback(client, 'GET', ['/accounting/accounts', '/accounting/coa']);
  assertStatus(res, 200, `Resolve CoA account ${code}`);
  const rows = extractArray<{
    id: string;
    code: string;
    requiresPartner?: boolean;
    isGroup?: boolean;
  }>(res);
  const found = rows.find((r) => r.code === code);
  if (!found) {
    throw new Error(`CoA account ${code} not found`);
  }
  return found;
}

export async function fetchStockBalance(
  client: ErpApiClient,
  warehouseId: string,
  itemId: string,
): Promise<{ qtyOnHand: string; avgUnitCost: string; totalValue: string }> {
  const res = await client.get(
    `/inventory/balances?warehouseId=${encodeURIComponent(warehouseId)}&itemId=${encodeURIComponent(itemId)}`,
  );
  assertStatus(res, 200, 'Fetch stock balance');
  const rows = extractArray<Record<string, unknown>>(res);
  const match = rows.find((r) => r.warehouseId === warehouseId && r.itemId === itemId) ?? rows[0];
  if (!match) {
    return { qtyOnHand: '0.000000', avgUnitCost: '0.0000', totalValue: '0.0000' };
  }
  return {
    qtyOnHand: String(match.qtyOnHand ?? '0.000000'),
    avgUnitCost: String(match.avgUnitCost ?? '0.0000'),
    totalValue: String(match.totalValue ?? '0.0000'),
  };
}

export async function createStockItem(
  client: ErpApiClient,
  ctx: SeededContext,
  sku: string,
  opts: {
    standardCost?: string;
    salePrice?: string;
    baseUomId?: string;
    allowNegativeStock?: boolean;
    itemType?: 'STOCK' | 'SERVICE';
  } = {},
): Promise<{ id: string; sku: string }> {
  const res = await client.post('/master-data/items', {
    sku,
    nameEn: `Scenario Item ${sku}`,
    nameAr: `صنف سيناريو ${sku}`,
    categoryId: ctx.catGenId,
    baseUomId: opts.baseUomId ?? ctx.uomPcsId,
    itemType: opts.itemType ?? 'STOCK',
    standardCost: opts.standardCost ?? '100.0000',
    salePrice: opts.salePrice ?? '150.0000',
    defaultTaxId: ctx.vat15Id,
    allowNegativeStock: opts.allowNegativeStock ?? false,
  });
  assertStatus(res, [200, 201], `Create item ${sku}`);
  return unwrapData<{ id: string; sku: string }>(res);
}

export async function loginFinanceClient(): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached('finance@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
  assertStatus(res, [200, 201], 'Finance Manager login');
  return client;
}

export async function submitApprovePostDoc(
  client: ErpApiClient,
  baseRoute: string,
  id: string,
  comment = 'Automated E2E approval',
  approverClient?: ErpApiClient,
): Promise<Record<string, unknown>> {
  const submitRes = await client.post(`${baseRoute}/${id}/submit`, {});
  assertStatus(submitRes, [200, 201], `Submit ${baseRoute}/${id}`);
  const sub = unwrapData<Record<string, unknown>>(submitRes);
  if (sub.status === 'PENDING_APPROVAL') {
    const approver = approverClient ?? client;
    const appRes = await approver.post(`${baseRoute}/${id}/approve`, { comment });
    assertStatus(appRes, [200, 201], `Approve ${baseRoute}/${id}`);
  }
  const postRes = await client.post(`${baseRoute}/${id}/post`, {});
  assertStatus(postRes, [200, 201], `Post ${baseRoute}/${id}`);
  return unwrapData<Record<string, unknown>>(postRes);
}

export async function createAndPostGrn(
  client: ErpApiClient,
  opts: {
    partnerId: string;
    warehouseId: string;
    branchId?: string;
    docDate?: string;
    currencyCode?: string;
    exchangeRate?: string;
    sourceDocumentId?: string;
    approverClient?: ErpApiClient;
    lines: Array<{
      itemId: string;
      uomId: string;
      qty: string;
      unitPrice: string;
      taxId?: string | null;
    }>;
  },
): Promise<Record<string, unknown>> {
  const createRes = await requestWithFallback(client, 'POST', ['/purchasing/documents', '/purchasing/receipts'], {
    branchId: opts.branchId,
    docType: 'RECEIPT',
    sourceDocumentId: opts.sourceDocumentId,
    partnerId: opts.partnerId,
    warehouseId: opts.warehouseId,
    docDate: opts.docDate ?? '2026-11-29',
    currencyCode: opts.currencyCode ?? 'SAR',
    exchangeRate: opts.exchangeRate ?? '1.000000',
    lines: opts.lines,
  });
  assertStatus(createRes, [200, 201], 'Create GRN');
  const created = unwrapData<{ id: string }>(createRes);
  return submitApprovePostDoc(
    client,
    '/purchasing/documents',
    created.id,
    'Automated E2E approval',
    opts.approverClient,
  );
}

export async function createAndPostSalesInvoice(
  client: ErpApiClient,
  opts: {
    partnerId: string;
    warehouseId?: string;
    branchId?: string;
    docDate?: string;
    dueDate?: string;
    currencyCode?: string;
    exchangeRate?: string;
    sourceDocumentId?: string;
    notes?: string;
    approverClient?: ErpApiClient;
    lines: Array<{
      itemId: string;
      uomId: string;
      qty: string;
      unitPrice: string;
      discountAmount?: string;
      taxId?: string | null;
      description?: string;
    }>;
  },
): Promise<Record<string, unknown>> {
  const createRes = await requestWithFallback(client, 'POST', ['/sales/documents', '/sales/invoices'], {
    branchId: opts.branchId,
    docType: 'INVOICE',
    sourceDocumentId: opts.sourceDocumentId,
    partnerId: opts.partnerId,
    warehouseId: opts.warehouseId,
    docDate: opts.docDate ?? '2026-11-29',
    dueDate: opts.dueDate,
    currencyCode: opts.currencyCode ?? 'SAR',
    exchangeRate: opts.exchangeRate ?? '1.000000',
    notes: opts.notes,
    lines: opts.lines,
  });
  assertStatus(createRes, [200, 201], 'Create Sales Invoice');
  const created = unwrapData<{ id: string }>(createRes);
  return submitApprovePostDoc(
    client,
    '/sales/documents',
    created.id,
    'Automated E2E approval',
    opts.approverClient,
  );
}

export function decodeJwtSub(token: string): string | undefined {
  const parts = token.split('.');
  const payloadPart = parts[1];
  if (!payloadPart) {
    return undefined;
  }
  const normalized = payloadPart.replace(/-/g, '+').replace(/_/g, '/');
  const parsed = JSON.parse(Buffer.from(normalized, 'base64').toString('utf8')) as {
    sub?: string;
    userId?: string;
  };
  return parsed.sub ?? parsed.userId;
}

export function expectArabicText(value: string, context = 'Arabic text'): void {
  expect(value, context).toMatch(/[\u0600-\u06FF]/);
}
