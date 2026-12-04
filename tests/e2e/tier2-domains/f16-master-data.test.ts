import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertErrorEnvelope,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface UomRecord {
  id: string;
  code: string;
}

interface ItemRecord {
  id: string;
  sku: string;
  baseUomId: string;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'records']) {
      if (Array.isArray(rec[key])) {
        return rec[key] as T[];
      }
    }
  }
  throw new Error(`Expected array payload, got: ${JSON.stringify(payload)}`);
}

async function loginAs(email: string, password: string): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const res = await client.loginCached(email, password);
  assertStatus(res, [200, 201], `Login as ${email}`);
  return client;
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F16): modules/domains/master-data Constraints, Tenant Isolation & RBAC — Boundary Cases',
  () => {
    it('rejects duplicate SKU, duplicate partner code, and duplicate UoM code in same company', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const dupUomRes = await client.post('/master-data/uoms', {
        code: 'PCS',
        nameEn: 'Duplicate Piece',
        nameAr: 'قطعة مكررة',
        isBase: true,
      });
      assertErrorEnvelope(dupUomRes, [400, 409, 422], 'Duplicate UoM code');

      const dupItemRes = await client.post('/master-data/items', {
        sku: 'ITEM-001',
        nameEn: 'Duplicate Laptop',
        nameAr: 'صنف مكرر',
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '100.0000',
        salePrice: '200.0000',
      });
      assertErrorEnvelope(dupItemRes, [400, 409, 422], 'Duplicate item SKU');

      const dupPartnerRes = await client.post('/master-data/partners', {
        code: 'CUST-001',
        partnerType: 'CUSTOMER',
        nameEn: 'Duplicate Customer',
        nameAr: 'عميل مكرر',
      });
      assertErrorEnvelope(dupPartnerRes, [400, 409, 422], 'Duplicate partner code');
    });

    it('rejects zero/negative UoM conversion factor and self-conversion (fromUomId === toUomId)', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS');
      const box = uoms.find((u) => u.code === 'BOX');
      if (!pcs || !box) {
        throw new Error('Seeded PCS/BOX missing');
      }

      const zeroRes = await client.post('/master-data/uom-conversions', {
        fromUomId: box.id,
        toUomId: pcs.id,
        conversionFactor: '0.000000',
      });
      assertErrorEnvelope(zeroRes, [400, 422], 'Zero UoM conversion factor');

      const negRes = await client.post('/master-data/uom-conversions', {
        fromUomId: box.id,
        toUomId: pcs.id,
        conversionFactor: '-5.000000',
      });
      assertErrorEnvelope(negRes, [400, 422], 'Negative UoM conversion factor');

      const selfRes = await client.post('/master-data/uom-conversions', {
        fromUomId: pcs.id,
        toUomId: pcs.id,
        conversionFactor: '1.000000',
      });
      assertErrorEnvelope(selfRes, [400, 422], 'Self UoM conversion');
    });

    it('rejects negative standardCost/salePrice/creditLimit and >4 decimal place monetary strings', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const negPriceRes = await client.post('/master-data/items', {
        sku: runTag('NEG'),
        nameEn: 'Negative Price Item',
        nameAr: 'سعر سالب',
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '-0.0001',
        salePrice: '10.0000',
      });
      assertErrorEnvelope(negPriceRes, [400, 422], 'Negative standardCost');

      const scaleOverflowRes = await client.post('/master-data/items', {
        sku: runTag('OVR'),
        nameEn: 'Scale Overflow Item',
        nameAr: 'دقة زائدة',
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '10.0000',
        salePrice: '12.12345',
      });
      assertErrorEnvelope(scaleOverflowRes, [400, 422], 'Over-scale 5dp salePrice');

      const negCreditRes = await client.post('/master-data/partners', {
        code: runTag('NEGCR'),
        partnerType: 'CUSTOMER',
        nameEn: 'Bad Credit Limit',
        nameAr: 'حد ائتمان سالب',
        creditLimit: '-100.0000',
      });
      assertErrorEnvelope(negCreditRes, [400, 422], 'Negative creditLimit');
    });

    it('rejects invalid partnerType/itemType enums and malformed partner email', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('PCS UoM missing');
      }

      const badEnumRes = await client.post('/master-data/partners', {
        code: runTag('BADE'),
        partnerType: 'VENDOR',
        nameEn: 'Invalid Type',
        nameAr: 'نوع خاطئ',
      });
      assertErrorEnvelope(badEnumRes, [400, 422], 'Invalid partnerType enum');

      const badEmailRes = await client.post('/master-data/partners', {
        code: runTag('BADEM'),
        partnerType: 'CUSTOMER',
        nameEn: 'Bad Email Partner',
        nameAr: 'بريد خاطئ',
        email: 'not-an-email',
      });
      assertErrorEnvelope(badEmailRes, [400, 422], 'Invalid partner email');

      const badItemEnumRes = await client.post('/master-data/items', {
        sku: runTag('BADIT'),
        nameEn: 'Invalid Item Type',
        nameAr: 'نوع صنف خاطئ',
        baseUomId: pcs.id,
        itemType: 'DIGITAL',
      });
      assertErrorEnvelope(badItemEnumRes, [400, 422], 'Invalid itemType enum');
    });

    it('rejects price list items with zero minQty, negative unitPrice, or validTo < validFrom', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!item1) {
        throw new Error('Seeded ITEM-001 missing');
      }

      const zeroMinQtyRes = await client.post('/master-data/price-lists', {
        code: runTag('PLZ').slice(0, 24),
        nameEn: 'Invalid Price List',
        nameAr: 'قائمة غير صالحة',
        currencyCode: 'SAR',
        priceListType: 'SALES',
        items: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            minQty: '0.000000',
            unitPrice: '100.0000',
          },
        ],
      });
      assertErrorEnvelope(zeroMinQtyRes, [400, 422], 'Zero minQty in price list');

      const negUnitPriceRes = await client.post('/master-data/price-lists', {
        code: runTag('PLN').slice(0, 24),
        nameEn: 'Negative Price List',
        nameAr: 'قائمة سعر سالب',
        currencyCode: 'SAR',
        priceListType: 'SALES',
        items: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            minQty: '1.000000',
            unitPrice: '-10.0000',
          },
        ],
      });
      assertErrorEnvelope(negUnitPriceRes, [400, 422], 'Negative unitPrice in price list');

      const badDatesRes = await client.post('/master-data/price-lists', {
        code: runTag('PLD').slice(0, 24),
        nameEn: 'Invalid Date Range Price List',
        nameAr: 'تاريخ غير صالح',
        currencyCode: 'SAR',
        priceListType: 'SALES',
        items: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            minQty: '1.000000',
            unitPrice: '100.0000',
            validFrom: '2026-12-01',
            validTo: '2026-01-01',
          },
        ],
      });
      assertErrorEnvelope(badDatesRes, [400, 422], 'validTo before validFrom');
    });

    it('enforces cross-company tenant isolation when querying or creating items under foreign X-Company-Id', async () => {
      const client = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const items = extractList<ItemRecord>(await client.get('/master-data/items?search=ITEM-001'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!item1) {
        throw new Error('Seeded ITEM-001 missing');
      }

      const foreignCompanyId = crypto.randomUUID();
      const getForeignRes = await client.get(`/master-data/items/${item1.id}`, {
        'X-Company-Id': foreignCompanyId,
      });
      assertErrorEnvelope(getForeignRes, [403, 404], 'Cross-company GET item');

      const postForeignRes = await client.post(
        '/master-data/items',
        {
          sku: runTag('FGN'),
          nameEn: 'Foreign Item',
          nameAr: 'صنف أجنبي',
          baseUomId: item1.baseUomId,
          itemType: 'STOCK',
        },
        { 'X-Company-Id': foreignCompanyId },
      );
      assertErrorEnvelope(postForeignRes, [400, 403, 404], 'Cross-company POST item');
    });

    it('enforces RBAC permissions rejecting low-privilege user attempting to create items or price lists (HTTP 403)', async () => {
      const admin = await loginAs(
        SEEDED_ADMIN_CREDENTIALS.email,
        SEEDED_ADMIN_CREDENTIALS.password,
      );
      const items = extractList<ItemRecord>(await admin.get('/master-data/items?search=ITEM-001'));
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!item1) {
        throw new Error('Seeded ITEM-001 missing');
      }

      const jeddah = await loginAs('jeddah@erp.local', SEEDED_ADMIN_CREDENTIALS.password);
      const createItemRes = await jeddah.post('/master-data/items', {
        sku: runTag('NOAUTH'),
        nameEn: 'Unauthorized Item',
        nameAr: 'صنف غير مصرح',
        baseUomId: item1.baseUomId,
        itemType: 'STOCK',
      });
      assertErrorEnvelope(createItemRes, [403], 'BRANCH_CLERK/SALES_USER POST /master-data/items');

      const createPlRes = await jeddah.post('/master-data/price-lists', {
        code: runTag('NOPL').slice(0, 24),
        nameEn: 'Unauthorized Price List',
        nameAr: 'قائمة غير مصرحة',
        currencyCode: 'SAR',
        priceListType: 'SALES',
        items: [],
      });
      assertErrorEnvelope(
        createPlRes,
        [403],
        'BRANCH_CLERK/SALES_USER POST /master-data/price-lists',
      );
    });
  },
);
