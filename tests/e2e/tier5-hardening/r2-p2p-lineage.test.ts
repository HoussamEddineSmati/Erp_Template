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
  createStockItem,
  fetchStockBalance,
  resolveSeededContext,
  submitApprovePostDoc,
} from '../tier4-scenarios/_scenario-helpers.js';

/**
 * Tier 5 / R2 (BE-2): PURCHASING business integrity over the live API.
 * Self-isolating: creates its own supplier and item. Document amounts stay
 * below the 5,000 SAR purchase approval threshold.
 */
describe.skipIf(!shouldRunLiveApi())('Tier 5 R2: purchasing lineage, debit notes, base-currency rate', () => {
  interface Fixture {
    client: ErpApiClient;
    ctx: SeededContext;
    supplierId: string;
    itemId: string;
  }

  async function setup(): Promise<Fixture> {
    const client = new ErpApiClient();
    assertStatus(
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
      [200, 201],
      'Admin login',
    );
    const ctx = await resolveSeededContext(client);
    const tag = `ZZ-${runTag('R2P')}`; // sorts after seeded SUPP-/ITEM- codes (first-page lookups)
    const supRes = await client.post('/master-data/partners', {
      branchId: ctx.branchRydId,
      code: tag,
      partnerType: 'SUPPLIER',
      nameEn: `R2 Supplier ${tag}`,
      nameAr: `مورد ${tag}`,
    });
    assertStatus(supRes, [200, 201], 'Create supplier');
    const item = await createStockItem(client, ctx, tag, { standardCost: '10.0000', salePrice: '20.0000' });
    return { client, ctx, supplierId: unwrapData<{ id: string }>(supRes).id, itemId: item.id };
  }

  const line = (f: Fixture, qty: string, price = '10.0000') => ({
    itemId: f.itemId,
    uomId: f.ctx.uomPcsId,
    qty,
    unitPrice: price,
    taxId: f.ctx.vat15Id,
  });

  async function create(f: Fixture, docType: string, qty: string, extra: Record<string, unknown> = {}) {
    const res = await f.client.post('/purchasing/documents', {
      docType,
      partnerId: f.supplierId,
      docDate: '2026-11-29',
      lines: [line(f, qty)],
      ...extra,
    });
    assertStatus(res, [200, 201], `Create ${docType}`);
    return unwrapData<{ id: string }>(res);
  }

  const post = (f: Fixture, id: string) => submitApprovePostDoc(f.client, '/purchasing/documents', id);

  async function tryPost(f: Fixture, id: string) {
    const sub = await f.client.post(`/purchasing/documents/${id}/submit`, {});
    assertStatus(sub, [200, 201], 'Submit');
    return f.client.post(`/purchasing/documents/${id}/post`, {});
  }

  const qtyOnHand = async (f: Fixture) =>
    (await fetchStockBalance(f.client, f.ctx.whRydId, f.itemId)).qtyOnHand;

  it('B1: base-currency documents carry rate 1 (any other rate is 422); foreign currency keeps the supplied rate', async () => {
    const f = await setup();
    const bad = await f.client.post('/purchasing/documents', {
      docType: 'BILL',
      partnerId: f.supplierId,
      docDate: '2026-11-29',
      supplierInvoiceNo: `B1-${runTag()}`,
      exchangeRate: '0.500000',
      lines: [line(f, '1')],
    });
    assertErrorEnvelope(bad, [422], 'SAR bill with rate 0.5');

    const ok = unwrapData<{ id: string; exchangeRate: string }>(
      await f.client.post('/purchasing/documents', {
        docType: 'BILL',
        partnerId: f.supplierId,
        docDate: '2026-11-29',
        supplierInvoiceNo: `B1b-${runTag()}`,
        lines: [line(f, '1')],
      }),
    );
    expect(ok.exchangeRate).toBe('1.000000');
    assertErrorEnvelope(
      await f.client.request('PATCH', `/purchasing/documents/${ok.id}`, { exchangeRate: '2.000000' }),
      [422],
      'PATCH SAR bill rate',
    );

    const usd = unwrapData<{ exchangeRate: string }>(
      await f.client.post('/purchasing/documents', {
        docType: 'BILL',
        partnerId: f.supplierId,
        docDate: '2026-11-29',
        supplierInvoiceNo: `B1c-${runTag()}`,
        currencyCode: 'USD',
        exchangeRate: '3.700000',
        lines: [line(f, '1')],
      }),
    );
    expect(usd.exchangeRate).toBe('3.700000');
  });

  it('M4: receipts capped by the order, bills capped by received qty (cumulative), warehouse bill vs receipt guard, reversal blocked by posted children', async () => {
    const f = await setup();
    const order = await create(f, 'ORDER', '5', { warehouseId: f.ctx.whRydId });
    await post(f, order.id);

    const grn1 = await create(f, 'RECEIPT', '3', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    await post(f, grn1.id);
    expect(await qtyOnHand(f)).toBe('3.000000');

    const grnOver = await create(f, 'RECEIPT', '3', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    assertErrorEnvelope(await tryPost(f, grnOver.id), [422], 'over-receipt vs order');
    expect(await qtyOnHand(f)).toBe('3.000000');

    const grn2 = await create(f, 'RECEIPT', '2', { sourceDocumentId: order.id, warehouseId: f.ctx.whRydId });
    await post(f, grn2.id);
    expect(await qtyOnHand(f)).toBe('5.000000');

    const mkBill = (qty: string, grnId: string) =>
      create(f, 'BILL', qty, { sourceDocumentId: grnId, supplierInvoiceNo: `S-${runTag()}` });

    await post(f, (await mkBill('2', grn1.id)).id);
    const billOver = await mkBill('2', grn1.id); // 2 + 2 > received 3
    assertErrorEnvelope(await tryPost(f, billOver.id), [422], 'cumulative billed qty > received');
    await post(f, (await mkBill('1', grn1.id)).id); // exactly exhausts GRN1
    const billExhausted = await mkBill('1', grn1.id);
    assertErrorEnvelope(await tryPost(f, billExhausted.id), [422], 'bill after GRN fully billed');

    // a stock-receiving bill (warehouse, no GRN) straight from an order that has receipts -> 409
    const whBill = await create(f, 'BILL', '1', {
      sourceDocumentId: order.id,
      warehouseId: f.ctx.whRydId,
      supplierInvoiceNo: `W-${runTag()}`,
    });
    assertErrorEnvelope(await tryPost(f, whBill.id), [409], 'warehouse bill on received order');
    expect(await qtyOnHand(f)).toBe('5.000000');

    // GRN1 has POSTED bills -> cannot be reversed
    assertErrorEnvelope(
      await f.client.post(`/purchasing/documents/${grn1.id}/reverse`, { reason: 'has bills' }),
      [409],
      'reverse GRN with posted bills',
    );
    assertErrorEnvelope(
      await f.client.post(`/purchasing/documents/${order.id}/reverse`, { reason: 'has receipts' }),
      [409],
      'reverse order with posted receipts',
    );
  });

  it('M5: debit notes maintain bill.creditedAmount, are capped by the bill, and block bill reversal while POSTED', async () => {
    const f = await setup();
    const bill = await create(f, 'BILL', '2', { supplierInvoiceNo: `DN-${runTag()}` });
    const posted = (await post(f, bill.id)) as { grandTotal: string };
    expect(posted.grandTotal).toBe('23.0000');

    const getBill = async () =>
      unwrapData<{ creditedAmount: string }>(await f.client.get(`/purchasing/documents/${bill.id}`));
    expect((await getBill()).creditedAmount).toBe('0.0000');

    const dn1 = await create(f, 'DEBIT_NOTE', '1', { sourceDocumentId: bill.id });
    await post(f, dn1.id);
    expect((await getBill()).creditedAmount).toBe('11.5000');

    const dnTooBig = await create(f, 'DEBIT_NOTE', '2', { sourceDocumentId: bill.id });
    assertErrorEnvelope(await tryPost(f, dnTooBig.id), [422], 'cumulative debit > bill total');

    assertErrorEnvelope(
      await f.client.post(`/purchasing/documents/${bill.id}/reverse`, { reason: 'has debit note' }),
      [409],
      'reverse bill with posted debit note',
    );
    assertStatus(
      await f.client.post(`/purchasing/documents/${dn1.id}/reverse`, { reason: 'undo' }),
      [200, 201],
      'Reverse debit note',
    );
    expect((await getBill()).creditedAmount).toBe('0.0000');
    assertStatus(
      await f.client.post(`/purchasing/documents/${bill.id}/reverse`, { reason: 'clean' }),
      [200, 201],
      'Reverse bill after debit note reversed',
    );
  });

  it('m3: a reversal postingDate earlier than the original posting date is rejected 422', async () => {
    const f = await setup();
    const bill = await create(f, 'BILL', '1', { supplierInvoiceNo: `M3-${runTag()}` });
    await post(f, bill.id);
    assertErrorEnvelope(
      await f.client.post(`/purchasing/documents/${bill.id}/reverse`, { reason: 'back-dated', postingDate: '2026-11-01' }),
      [422],
      'reversal before original posting date',
    );
  });

  it('M8: approval thresholds use the base-currency amount (USD 2,000 @ 3.75 = 7,500 SAR >= 5,000 needs approval)', async () => {
    const f = await setup();
    const res = await f.client.post('/purchasing/documents', {
      docType: 'ORDER',
      partnerId: f.supplierId,
      warehouseId: f.ctx.whRydId,
      docDate: '2026-11-29',
      currencyCode: 'USD',
      exchangeRate: '3.750000',
      lines: [{ itemId: f.itemId, uomId: f.ctx.uomPcsId, qty: '1', unitPrice: '2000.0000' }],
    });
    assertStatus(res, [200, 201], 'Create USD order');
    const doc = unwrapData<{ id: string }>(res);
    const sub = unwrapData<{ status: string }>(await f.client.post(`/purchasing/documents/${doc.id}/submit`, {}));
    expect(sub.status).toBe('PENDING_APPROVAL');
  });

  it('m2: oversized amounts are rejected 422 before reaching the DB', async () => {
    const f = await setup();
    const huge = await f.client.post('/purchasing/documents', {
      docType: 'BILL',
      partnerId: f.supplierId,
      docDate: '2026-11-29',
      supplierInvoiceNo: `M2-${runTag()}`,
      lines: [{ itemId: f.itemId, uomId: f.ctx.uomPcsId, qty: '9999999999.000000', unitPrice: '999999999999.0000' }],
    });
    assertErrorEnvelope(huge, [422], 'line total >= 1e15');
  });
});
