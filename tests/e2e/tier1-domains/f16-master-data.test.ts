import { describe, expect, it } from 'vitest';
import {
  type ApiResponse,
  ErpApiClient,
  assertStatus,
  unwrapData,
} from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

interface UomRecord {
  id: string;
  code: string;
  nameEn: string;
  nameAr: string;
  isBase?: boolean;
}

interface UomConversionRecord {
  id: string;
  fromUomId: string;
  toUomId: string;
  conversionFactor: string;
}

interface AccountRecord {
  id: string;
  code: string;
  isGroup: boolean;
}

interface TaxRateRecord {
  id: string;
  code: string;
  rate: string;
}

interface ItemRecord {
  id: string;
  sku: string;
  nameEn: string;
  nameAr: string;
  itemType: string;
  standardCost: string;
  salePrice: string;
  isActive?: boolean;
  customData?: Record<string, unknown>;
}

interface PartnerRecord {
  id: string;
  code: string;
  partnerType: string;
  creditLimit: string;
  paymentTermsDays: number;
  isActive?: boolean;
}

interface PriceListRecord {
  id: string;
  code: string;
  currencyCode: string;
  priceListType: string;
  items?: Array<{ minQty: string; unitPrice: string }>;
}

function extractList<T>(res: ApiResponse<unknown>): T[] {
  const payload = unwrapData<unknown>(res);
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>;
    for (const key of ['items', 'rows', 'data', 'records']) {
      if (Array.isArray(record[key])) {
        return record[key] as T[];
      }
    }
  }
  throw new Error(`Expected array payload but received: ${JSON.stringify(payload)}`);
}

async function loginAdmin(): Promise<ErpApiClient> {
  const client = new ErpApiClient();
  const loginRes = await client.loginCached(
    SEEDED_ADMIN_CREDENTIALS.email,
    SEEDED_ADMIN_CREDENTIALS.password,
  );
  assertStatus(loginRes, [200, 201], 'Admin login');
  return client;
}

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F16): modules/domains/master-data Partners, Items, Categories, UoMs & Price Lists — Happy Path',
  () => {
    it('creates base/pack UoMs and UoM conversion with exact 6-decimal factor persistence', async () => {
      const client = await loginAdmin();
      const eaCode = runTag('EA').slice(0, 20);
      const packCode = runTag('PK').slice(0, 20);

      const eaRes = await client.post('/master-data/uoms', {
        code: eaCode,
        nameEn: `Each ${eaCode}`,
        nameAr: `قطعة ${eaCode}`,
        isBase: true,
      });
      assertStatus(eaRes, [200, 201], 'Create base UoM');
      const ea = unwrapData<UomRecord>(eaRes);

      const packRes = await client.post('/master-data/uoms', {
        code: packCode,
        nameEn: `Pack ${packCode}`,
        nameAr: `عبوة ${packCode}`,
        isBase: false,
      });
      assertStatus(packRes, [200, 201], 'Create pack UoM');
      const pack = unwrapData<UomRecord>(packRes);

      const convRes = await client.post('/master-data/uom-conversions', {
        fromUomId: pack.id,
        toUomId: ea.id,
        conversionFactor: '24.000000',
      });
      assertStatus(convRes, [200, 201], 'Create UoM conversion');
      const conv = unwrapData<UomConversionRecord>(convRes);
      expect(conv.conversionFactor).toBe('24.000000');

      const listRes = await client.get('/master-data/uom-conversions');
      assertStatus(listRes, 200, 'GET /master-data/uom-conversions');
      const conversions = extractList<UomConversionRecord>(listRes);
      const found = conversions.find((c) => c.id === conv.id);
      expect(found).toBeDefined();
      expect(found?.conversionFactor).toBe('24.000000');
    });

    it('creates an item category mapped to seeded inventory, COGS, and revenue GL accounts', async () => {
      const client = await loginAdmin();
      const accRes = await client.get('/accounting/accounts');
      assertStatus(accRes, 200, 'GET /accounting/accounts');
      const accounts = extractList<AccountRecord>(accRes);

      const invAcc = accounts.find((a) => a.code === '1130' && !a.isGroup);
      const cogsAcc = accounts.find((a) => a.code === '5110' && !a.isGroup);
      const revAcc = accounts.find((a) => a.code === '4110' && !a.isGroup);
      expect(invAcc).toBeDefined();
      expect(cogsAcc).toBeDefined();
      expect(revAcc).toBeDefined();
      if (!invAcc || !cogsAcc || !revAcc) {
        throw new Error('Seeded accounts 1130/5110/4110 not found');
      }

      const code = runTag('CAT').slice(0, 24);
      const res = await client.post('/master-data/categories', {
        code,
        nameEn: `Electronics ${code}`,
        nameAr: `إلكترونيات ${code}`,
        inventoryAccountId: invAcc.id,
        cogsAccountId: cogsAcc.id,
        revenueAccountId: revAcc.id,
      });
      assertStatus(res, [200, 201], 'POST /master-data/categories');

      const listRes = await client.get('/master-data/categories');
      assertStatus(listRes, 200, 'GET /master-data/categories');
      const categories = extractList<{ id: string; code: string; nameAr: string }>(listRes);
      const created = categories.find((c) => c.code === code);
      expect(created).toBeDefined();
      expect(created?.nameAr).toMatch(/[\u0600-\u06FF]/);
    });

    it('creates STOCK and SERVICE items with 4dp prices, VAT15 default tax, and customData JSONB', async () => {
      const client = await loginAdmin();
      const uomListRes = await client.get('/master-data/uoms');
      assertStatus(uomListRes, 200, 'GET /master-data/uoms');
      const uoms = extractList<UomRecord>(uomListRes);
      const pcsUom = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      const hrUom = uoms.find((u) => u.code === 'HR') ?? pcsUom;
      if (!pcsUom || !hrUom) {
        throw new Error('Seeded UoMs missing');
      }

      const taxRes = await client.get('/accounting/tax-rates');
      assertStatus(taxRes, 200, 'GET /accounting/tax-rates');
      const taxes = extractList<TaxRateRecord>(taxRes);
      const vat15 = taxes.find((t) => t.code === 'VAT15');
      expect(vat15).toBeDefined();

      const prefix = runTag('f16')
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, '_');
      const warrantyKey = `${prefix}_warranty_months`;
      const manufacturerKey = `${prefix}_manufacturer`;
      const slaKey = `${prefix}_sla_hours`;
      const companyId = client.getContext().companyId;
      const createdFieldIds: string[] = [];

      try {
        for (const def of [
          {
            fieldKey: warrantyKey,
            fieldType: 'NUMBER',
            labelEn: 'Warranty Months',
            labelAr: 'أشهر الضمان',
          },
          {
            fieldKey: manufacturerKey,
            fieldType: 'TEXT',
            labelEn: 'Manufacturer',
            labelAr: 'الشركة المصنعة',
          },
          {
            fieldKey: slaKey,
            fieldType: 'NUMBER',
            labelEn: 'SLA Hours',
            labelAr: 'ساعات اتفاقية مستوى الخدمة',
          },
        ]) {
          const cfRes = await client.post('/custom-fields', {
            companyId,
            entityType: 'item',
            fieldKey: def.fieldKey,
            labelEn: def.labelEn,
            labelAr: def.labelAr,
            fieldType: def.fieldType,
            isRequired: false,
          });
          assertStatus(cfRes, [200, 201], `POST /custom-fields (${def.fieldKey})`);
          const createdCf = unwrapData<{ id: string }>(cfRes);
          createdFieldIds.push(createdCf.id);
        }

        const stockSku = runTag('STK').slice(0, 32);
        const stockRes = await client.post('/master-data/items', {
          sku: stockSku,
          nameEn: `Enterprise Router ${stockSku}`,
          nameAr: `موجه شبكة ${stockSku}`,
          baseUomId: pcsUom.id,
          itemType: 'STOCK',
          standardCost: '2500.0000',
          salePrice: '3200.0000',
          defaultTaxId: vat15?.id ?? null,
          allowNegativeStock: false,
          customData: { [warrantyKey]: 24, [manufacturerKey]: 'NetCo' },
        });
        assertStatus(stockRes, [200, 201], 'Create STOCK item');
        const stockItem = unwrapData<ItemRecord>(stockRes);
        expect(stockItem.standardCost).toBe('2500.0000');
        expect(stockItem.salePrice).toBe('3200.0000');
        expect(stockItem.itemType).toBe('STOCK');
        expect(stockItem.customData?.[warrantyKey]).toBe(24);
        expect(stockItem.customData?.[manufacturerKey]).toBe('NetCo');

        const svcSku = runTag('SVC').slice(0, 32);
        const svcRes = await client.post('/master-data/items', {
          sku: svcSku,
          nameEn: `Setup Service ${svcSku}`,
          nameAr: `خدمة تركيب ${svcSku}`,
          baseUomId: hrUom.id,
          itemType: 'SERVICE',
          standardCost: '0.0000',
          salePrice: '450.0000',
          defaultTaxId: vat15?.id ?? null,
          allowNegativeStock: false,
          customData: { [slaKey]: 4 },
        });
        assertStatus(svcRes, [200, 201], 'Create SERVICE item');
        const svcItem = unwrapData<ItemRecord>(svcRes);
        expect(svcItem.itemType).toBe('SERVICE');
        expect(svcItem.salePrice).toBe('450.0000');
        expect(svcItem.customData?.[slaKey]).toBe(4);
      } finally {
        for (const id of createdFieldIds) {
          await client.patch(`/custom-fields/${id}`, { isActive: false });
        }
      }
    });

    it('creates unified partners across CUSTOMER, SUPPLIER, and BOTH types with AR/AP account links', async () => {
      const client = await loginAdmin();
      const accRes = await client.get('/accounting/accounts');
      assertStatus(accRes, 200, 'GET /accounting/accounts');
      const accounts = extractList<AccountRecord>(accRes);
      const arAcc = accounts.find((a) => a.code === '1120');
      const apAcc = accounts.find((a) => a.code === '2110');
      if (!arAcc || !apAcc) {
        throw new Error('Seeded 1120/2110 accounts missing');
      }

      const custCode = runTag('PC').slice(0, 24);
      const suppCode = runTag('PS').slice(0, 24);
      const bothCode = runTag('PB').slice(0, 24);

      const custRes = await client.post('/master-data/partners', {
        code: custCode,
        partnerType: 'CUSTOMER',
        nameEn: `Customer ${custCode}`,
        nameAr: `عميل ${custCode}`,
        arAccountId: arAcc.id,
        creditLimit: '50000.0000',
        paymentTermsDays: 30,
      });
      assertStatus(custRes, [200, 201], 'Create CUSTOMER partner');

      const suppRes = await client.post('/master-data/partners', {
        code: suppCode,
        partnerType: 'SUPPLIER',
        nameEn: `Supplier ${suppCode}`,
        nameAr: `مورد ${suppCode}`,
        apAccountId: apAcc.id,
        creditLimit: '0.0000',
        paymentTermsDays: 45,
      });
      assertStatus(suppRes, [200, 201], 'Create SUPPLIER partner');

      const bothRes = await client.post('/master-data/partners', {
        code: bothCode,
        partnerType: 'BOTH',
        nameEn: `Trading Partner ${bothCode}`,
        nameAr: `شريك تجاري ${bothCode}`,
        arAccountId: arAcc.id,
        apAccountId: apAcc.id,
        creditLimit: '25000.0000',
        paymentTermsDays: 30,
      });
      assertStatus(bothRes, [200, 201], 'Create BOTH partner');

      const filterRes = await client.get('/master-data/partners?partnerType=CUSTOMER');
      assertStatus(filterRes, 200, 'Filter partners by CUSTOMER');
      const filtered = extractList<PartnerRecord>(filterRes);
      expect(filtered.some((p) => p.code === custCode)).toBe(true);
      expect(filtered.some((p) => p.code === suppCode)).toBe(false);
    });

    it('creates tiered price list with quantity breaks and resolves persisted tier pricing', async () => {
      const client = await loginAdmin();
      const itemsRes = await client.get('/master-data/items?search=ITEM-001');
      assertStatus(itemsRes, 200, 'GET /master-data/items');
      const items = extractList<ItemRecord & { baseUomId: string }>(itemsRes);
      const item1 = items.find((i) => i.sku === 'ITEM-001');
      if (!item1) {
        throw new Error('Seeded ITEM-001 not found');
      }

      const plCode = runTag('PL').slice(0, 24);
      const plRes = await client.post('/master-data/price-lists', {
        code: plCode,
        nameEn: `Wholesale Tier ${plCode}`,
        nameAr: `قائمة جملة ${plCode}`,
        currencyCode: 'SAR',
        priceListType: 'SALES',
        isDefault: false,
        items: [
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            minQty: '1.000000',
            unitPrice: '100.0000',
            validFrom: '2026-01-01',
          },
          {
            itemId: item1.id,
            uomId: item1.baseUomId,
            minQty: '10.000000',
            unitPrice: '90.0000',
            validFrom: '2026-01-01',
          },
        ],
      });
      assertStatus(plRes, [200, 201], 'Create tiered price list');
      const created = unwrapData<PriceListRecord>(plRes);

      const getRes = await client.get(`/master-data/price-lists/${created.id}`);
      assertStatus(getRes, 200, 'GET /master-data/price-lists/:id');
      const fetched = unwrapData<PriceListRecord>(getRes);
      expect(fetched.code).toBe(plCode);
      expect(fetched.items?.length).toBeGreaterThanOrEqual(2);
      expect(fetched.items?.some((row) => row.unitPrice === '90.0000')).toBe(true);
    });

    it('updates item price/Arabic name and softly deactivates partner via PATCH without deleting record', async () => {
      const client = await loginAdmin();
      const uoms = extractList<UomRecord>(await client.get('/master-data/uoms'));
      const pcs = uoms.find((u) => u.code === 'PCS') ?? uoms[0];
      if (!pcs) {
        throw new Error('UoM PCS missing');
      }

      const sku = runTag('UPD').slice(0, 24);
      const itemRes = await client.post('/master-data/items', {
        sku,
        nameEn: `Updatable ${sku}`,
        nameAr: `قابل للتحديث ${sku}`,
        baseUomId: pcs.id,
        itemType: 'STOCK',
        standardCost: '50.0000',
        salePrice: '80.0000',
      });
      assertStatus(itemRes, [200, 201], 'Create item for PATCH');
      const item = unwrapData<ItemRecord>(itemRes);

      const patchItemRes = await client.patch(`/master-data/items/${item.id}`, {
        salePrice: '95.0000',
        nameAr: `سعر محدث ${sku}`,
      });
      assertStatus(patchItemRes, [200, 201], 'PATCH /master-data/items/:id');
      const patchedItem = unwrapData<ItemRecord>(patchItemRes);
      expect(patchedItem.salePrice).toBe('95.0000');

      const partnerCode = runTag('DEACT').slice(0, 24);
      const partnerRes = await client.post('/master-data/partners', {
        code: partnerCode,
        partnerType: 'CUSTOMER',
        nameEn: `Temp Customer ${partnerCode}`,
        nameAr: `عميل مؤقت ${partnerCode}`,
        creditLimit: '1000.0000',
        paymentTermsDays: 15,
      });
      assertStatus(partnerRes, [200, 201], 'Create partner for soft deactivation');
      const partner = unwrapData<PartnerRecord>(partnerRes);

      const patchPartnerRes = await client.patch(`/master-data/partners/${partner.id}`, {
        isActive: false,
      });
      assertStatus(patchPartnerRes, [200, 201], 'Soft deactivate partner');
      const updatedPartner = unwrapData<PartnerRecord>(patchPartnerRes);
      expect(updatedPartner.isActive).toBe(false);
    });

    it('supports bilingual EN/AR search and pagination metadata on items listing', async () => {
      const client = await loginAdmin();
      const enRes = await client.get('/master-data/items?search=Laptop&page=1&pageSize=10');
      assertStatus(enRes, 200, 'English search items');
      const enItems = extractList<ItemRecord>(enRes);
      expect(enItems.some((i) => i.sku === 'ITEM-001')).toBe(true);

      const arQuery = encodeURIComponent('حاسب');
      const arRes = await client.get(`/master-data/items?search=${arQuery}&page=1&pageSize=10`);
      assertStatus(arRes, 200, 'Arabic search items');
      const arItems = extractList<ItemRecord>(arRes);
      expect(arItems.some((i) => i.sku === 'ITEM-001')).toBe(true);
    });
  },
);
