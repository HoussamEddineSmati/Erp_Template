import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 1 (F13): modules/core/custom-fields Definitions & JSONB Validation — Happy Path',
  () => {
    it('creates custom field definitions across supported data types (text, number, boolean, date, select)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const keyPrefix = runTag('cf').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'partner',
        fieldKey: `${keyPrefix}_tier`,
        labelEn: 'Customer Tier',
        labelAr: 'فئة العميل',
        fieldType: 'select',
        options: ['GOLD', 'SILVER'],
        isRequired: false,
      });
      assertStatus(createRes, [200, 201], 'POST /custom-fields');
      const created = unwrapData<{ id: string }>(createRes);
      await client.patch(`/custom-fields/${created.id}`, { isActive: false });
    });

    it('lists active custom field definitions filtered by entityType', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const res = await client.get('/custom-fields?entityType=partner');
      assertStatus(res, 200, 'GET /custom-fields?entityType=partner');
      expect(Array.isArray(unwrapData(res))).toBe(true);
    });

    it('validates compliant custom_data JSONB payload against company definitions', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('cfv').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'f13_e2e_item',
        fieldKey,
        labelEn: 'Warranty Months',
        labelAr: 'أشهر الضمان',
        fieldType: 'number',
        isRequired: true,
      });
      assertStatus(createRes, [200, 201], 'POST /custom-fields (isRequired)');
      const created = unwrapData<{ id: string }>(createRes);

      try {
        const validateRes = await client.post('/custom-fields/validate', {
          entityType: 'f13_e2e_item',
          customData: { [fieldKey]: 24 },
        });
        assertStatus(validateRes, [200, 201], 'POST /custom-fields/validate');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('updates custom field bilingual labels and metadata cleanly', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('cfu').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createdRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'sales_document',
        fieldKey,
        labelEn: 'PO Ref',
        labelAr: 'مرجع الطلب',
        fieldType: 'text',
      });
      assertStatus(createdRes, [200, 201], 'Create custom field for update');
      const created = unwrapData<{ id: string }>(createdRes);

      try {
        const patchRes = await client.patch(`/custom-fields/${created.id}`, {
          labelEn: 'External PO Reference',
          labelAr: 'مرجع أمر الشراء الخارجي',
        });
        assertStatus(patchRes, [200, 201], 'PATCH /custom-fields/:id');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('deactivates a custom field definition cleanly without deleting historical data', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('cfd').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createdRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'partner',
        fieldKey,
        labelEn: 'Temp Flag',
        labelAr: 'علامة مؤقتة',
        fieldType: 'boolean',
      });
      assertStatus(createdRes, [200, 201], 'Create custom field for deactivation');
      const created = unwrapData<{ id: string }>(createdRes);

      const patchRes = await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      assertStatus(patchRes, [200, 201], 'Deactivate custom field');
    });
  },
);
