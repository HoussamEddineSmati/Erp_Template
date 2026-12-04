import { describe, expect, it } from 'vitest';
import {
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  type SeededContext,
  createAndPostGrn,
  createStockItem,
  fetchStockBalance,
  resolveSeededContext,
  submitApprovePostDoc,
} from '../tier4-scenarios/_scenario-helpers.js';

/**
 * Tier 5 / R2 (BE-2): SALES business integrity over the live API.
 * Self-isolating: creates its own customer, item and stock; every document
 * stays below the 10,000 SAR approval threshold unless stated.
 */
describe.skipIf(!shouldRunLiveApi())('Tier 5 R2: sales lineage, credit notes, base-currency rate', () => {
  interface Fixture {
    client: ErpApiClient;
    ctx: SeededContext;
    customerId: string;
    itemId: string;
  }

  async function setup(stockQty = '20.000000'): Promise<Fixture> {
    const client = new ErpApiClient();
    assertStatus(
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
      [200, 201],
      'Admin login',
    );
    const ctx = await resolveSeededContext(client);
    const tag = `ZZ-${runTag('R2S')}`; // sorts after seeded CUST-/ITEM- codes (first-page lookups)
    const custRes = await client.post('/master-data/partners', {
      branchId: ctx.branchRydId,
      code: tag,
      partnerType: 'CUSTOMER',
      nameEn: `R2 Customer ${tag}`,
      nameAr: `عميل ${tag}`,
      creditLimit: '1000000.0000',
    });
    assertStatus(custRes, [200, 201], 'Create customer');
    const item = await createStockItem(client, ctx, tag, {
      standardCost: '50.0000',
      salePrice: '100.0000',
    });
    await createAndPostGrn(client, {
      partnerId: ctx.supplierId,
      warehouseId: ctx.whRydId,
      lines: [{ itemId: item.id, uomId: ctx.uomPcsId, qty: stockQty, unitPrice: '50.0000', taxId: ctx.vat15Id }],
    });
    return { client, ctx, customerId: unwrapData<{ id: string }>(custRes).id, itemId: item.id };
  }

  const line = (f: Fixture, qty: string, price = '100.0000') => ({
    itemId: f.itemId,
    uomId: f.ctx.uomPcsId,
    qty,
    unitPrice: price,
    taxId: f.ctx.vat15Id,
  });

  async function create(
    f: Fixture,
    docType: string,
    qty: string,
    extra: Record<string, unknown> = {},
  ) {
    const res = await f.client.post('/sales/documents', {
      docType,
      partnerId: f.customerId,
      docDate: '2026-11-29',
      lines: [line(f, qty)],
      ...extra,
    });
    assertStatus(res, [200, 201], `Create ${docType}`);
    return unwrapData<{ id: string }>(res);
  }

  const post = (f: Fixture, id: string) => submitApprovePostDoc(f.client, '/sales/documents', id);

  async function tryPost(f: Fixture, id: string) {
    const sub = await f.client.post(`/sales/documents/${id}/submit`, {});
    assertStatus(sub, [200, 201], 'Submit');
    return f.client.post(`/sales/documents/${id}/post`, {});
  }

  const qtyOnHand = async (f: Fixture) =>
    (await fetchStockBalance(f.client, f.ctx.whRydId, f.itemId)).qtyOnHand;

  it('B1: base-currency documents carry rate 1 (any other rate is 422); foreign currency keeps the supplied rate', async () => {
    const f = await setup('1.000000');

    const bad = await f.client.post('/sales/documents', {
      docType: 'INVOICE',
      partnerId: f.customerId,
      docDate: '2026-11-29',
      exchangeRate: '50.000000',
      lines: [line(f, '1')],
    });
    assertErrorEnvelope(bad, [422], 'SAR invoice with rate 50');

    const noRate = unwrapData<{ id: string; exchangeRate: string; currencyCode: string }>(
      await f.client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: f.customerId,
        docDate: '2026-11-29',
        lines: [line(f, '1')],
      }),
    );
    expect(noRate.currencyCode).toBe('SAR');
    expect(noRate.exchangeRate).toBe('1.000000');

    const patch = await f.client.request('PATCH', `/sales/documents/${noRate.id}`, { exchangeRate: '3.000000' });
    assertErrorEnvelope(patch, [422], 'PATCH SAR invoice rate');

    const usd = unwrapData<{ exchangeRate: string }>(
      await f.client.post('/sales/documents', {
        docType: 'INVOICE',
        partnerId: f.customerId,
        docDate: '2026-11-29',
        currencyCode: 'USD',
        exchangeRate: '3.700000',
        lines: [line(f, '1')],
      }),
    );
    expect(usd.exchangeRate).toBe('3.700000');
  });

  it('M3: deliveries are capped by the order, one invoice per delivery, invoice <= delivered, no double stock deduction', async () => {
    const f = await setup('20.000000');
    const order = await create(f, 'ORDER', '5');
    await post(f, order.id);

    const dn1 = await create(f, 'DELIVERY', '3', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    await post(f, dn1.id);
    expect(await qtyOnHand(f)).toBe('17.000000');

    const dnOver = await create(f, 'DELIVERY', '3', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    assertErrorEnvelope(await tryPost(f, dnOver.id), [422], 'over-delivery vs order');
    expect(await qtyOnHand(f)).toBe('17.000000');

    const dn2 = await create(f, 'DELIVERY', '2', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    await post(f, dn2.id);
    expect(await qtyOnHand(f)).toBe('15.000000');

    // invoice > delivered qty
    const invOver = await create(f, 'INVOICE', '4', { sourceDocumentId: dn2.id });
    assertErrorEnvelope(await tryPost(f, invOver.id), [422], 'invoice qty > delivery qty');

    const inv1 = await create(f, 'INVOICE', '3', { sourceDocumentId: dn1.id });
    await post(f, inv1.id);
    const inv1Again = await create(f, 'INVOICE', '3', { sourceDocumentId: dn1.id });
    assertErrorEnvelope(await tryPost(f, inv1Again.id), [409], 'second invoice for the same delivery');
    // invoicing a delivery never moves stock
    expect(await qtyOnHand(f)).toBe('15.000000');

    // a stock-deducting invoice straight from an ORDER that already has deliveries -> 409
    const invWh = await create(f, 'INVOICE', '1', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    assertErrorEnvelope(await tryPost(f, invWh.id), [409], 'warehouse invoice on delivered order');
    expect(await qtyOnHand(f)).toBe('15.000000');

    // reversing a delivery that has a POSTED invoice -> 409
    const revDn = await f.client.post(`/sales/documents/${dn1.id}/reverse`, { reason: 'has invoice' });
    assertErrorEnvelope(revDn, [409], 'reverse delivery with posted invoice');
    // ... and an order with posted deliveries
    const revOrder = await f.client.post(`/sales/documents/${order.id}/reverse`, { reason: 'has deliveries' });
    assertErrorEnvelope(revOrder, [409], 'reverse order with posted deliveries');
  });

  it('M5: credit notes maintain invoice.creditedAmount, are capped by the invoice, and block invoice reversal while POSTED', async () => {
    const f = await setup('5.000000');
    const inv = await create(f, 'INVOICE', '2');
    const postedInv = (await post(f, inv.id)) as { grandTotal: string };
    expect(postedInv.grandTotal).toBe('230.0000');

    const getInv = async () =>
      unwrapData<{ creditedAmount: string; paidAmount: string }>(await f.client.get(`/sales/documents/${inv.id}`));
    expect((await getInv()).creditedAmount).toBe('0.0000');

    const cn1 = await create(f, 'CREDIT_NOTE', '1', { sourceDocumentId: inv.id });
    await post(f, cn1.id);
    expect((await getInv()).creditedAmount).toBe('115.0000');

    const cnTooBig = await create(f, 'CREDIT_NOTE', '2', { sourceDocumentId: inv.id });
    assertErrorEnvelope(await tryPost(f, cnTooBig.id), [422], 'cumulative credit > invoice total');
    expect((await getInv()).creditedAmount).toBe('115.0000');

    // currency must match the invoice
    const usdCn = await f.client.post('/sales/documents', {
      docType: 'CREDIT_NOTE',
      partnerId: f.customerId,
      docDate: '2026-11-29',
      sourceDocumentId: inv.id,
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      lines: [line(f, '1')],
    });
    assertErrorEnvelope(usdCn, [422], 'CN currency differs from invoice');

    const revInv = await f.client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'has credit note' });
    assertErrorEnvelope(revInv, [409], 'reverse invoice with posted credit note');

    const revCn = await f.client.post(`/sales/documents/${cn1.id}/reverse`, { reason: 'undo credit' });
    assertStatus(revCn, [200, 201], 'Reverse credit note');
    expect((await getInv()).creditedAmount).toBe('0.0000');
    assertStatus(
      await f.client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'now clean' }),
      [200, 201],
      'Reverse invoice after credit note reversed',
    );
  });

  it('m3: a reversal postingDate earlier than the original posting date is rejected 422', async () => {
    const f = await setup('1.000000');
    const inv = await create(f, 'INVOICE', '1');
    await post(f, inv.id);
    const early = await f.client.post(`/sales/documents/${inv.id}/reverse`, {
      reason: 'back-dated',
      postingDate: '2026-11-01',
    });
    assertErrorEnvelope(early, [422], 'reversal before original posting date');
    assertStatus(
      await f.client.post(`/sales/documents/${inv.id}/reverse`, { reason: 'same day', postingDate: '2026-11-29' }),
      [200, 201],
      'Reverse on the original posting date',
    );
  });

  it('M8: approval thresholds use the base-currency amount (USD 3,000 @ 3.75 = 11,250 SAR needs approval)', async () => {
    const f = await setup('1.000000');
    const res = await f.client.post('/sales/documents', {
      docType: 'INVOICE',
      partnerId: f.customerId,
      docDate: '2026-11-29',
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      lines: [{ itemId: f.itemId, uomId: f.ctx.uomPcsId, qty: '1', unitPrice: '3000.0000' }],
    });
    assertStatus(res, [200, 201], 'Create USD invoice');
    const doc = unwrapData<{ id: string; grandTotal: string }>(res);
    expect(doc.grandTotal).toBe('3000.0000');
    const sub = unwrapData<{ status: string }>(await f.client.post(`/sales/documents/${doc.id}/submit`, {}));
    expect(sub.status).toBe('PENDING_APPROVAL');
  });

  it('m2/DTO bounds: oversized amounts are 422, >500 lines is a 400 validation error', async () => {
    const f = await setup('1.000000');
    const huge = await f.client.post('/sales/documents', {
      docType: 'INVOICE',
      partnerId: f.customerId,
      docDate: '2026-11-29',
      lines: [
        { itemId: f.itemId, uomId: f.ctx.uomPcsId, qty: '9999999999.000000', unitPrice: '999999999999.0000' },
      ],
    });
    assertErrorEnvelope(huge, [422], 'line total >= 1e15');

    const tooMany = await f.client.post('/sales/documents', {
      docType: 'INVOICE',
      partnerId: f.customerId,
      docDate: '2026-11-29',
      lines: Array.from({ length: 501 }, () => line(f, '1')),
    });
    assertErrorEnvelope(tooMany, [400, 422], '501 lines');
  });
});
