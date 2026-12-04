import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertErrorEnvelope, assertStatus, unwrapData } from '../helpers/api-client.js';
import { shouldRunLiveApi } from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';

describe.skipIf(!shouldRunLiveApi())(
  'Tier 2 (F13): modules/core/custom-fields JSONB Validation & Isolation — Rejection Cases',
  () => {
    it('rejects validation when a required custom field is missing from custom_data', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('reqf').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'f13_e2e_partner',
        fieldKey,
        labelEn: 'Required License',
        labelAr: 'الترخيص المطلوب',
        fieldType: 'text',
        isRequired: true,
      });
      assertStatus(createRes, [200, 201], 'Create required custom field');
      const created = unwrapData<{ id: string }>(createRes);

      try {
        const validateRes = await client.post('/custom-fields/validate', {
          entityType: 'f13_e2e_partner',
          customData: {},
        });
        assertErrorEnvelope(validateRes, [400, 422], 'Missing required custom field');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('rejects type mismatch (non-numeric string for number/decimal field or bad date)', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('numf').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'item',
        fieldKey,
        labelEn: 'Shelf Weight',
        labelAr: 'الوزن',
        fieldType: 'number',
        isRequired: false,
      });
      assertStatus(createRes, [200, 201], 'Create number custom field');
      const created = unwrapData<{ id: string }>(createRes);

      try {
        const validateRes = await client.post('/custom-fields/validate', {
          entityType: 'item',
          customData: { [fieldKey]: 'not-a-number' },
        });
        assertErrorEnvelope(validateRes, [400, 422], 'Type mismatch on numeric custom field');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('rejects out-of-enum value for select custom field', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('self').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: client.getContext().companyId,
        entityType: 'sales_document',
        fieldKey,
        labelEn: 'Delivery Zone',
        labelAr: 'منطقة التوصيل',
        fieldType: 'select',
        options: ['CENTRAL', 'WEST'],
        isRequired: false,
      });
      assertStatus(createRes, [200, 201], 'Create select custom field');
      const created = unwrapData<{ id: string }>(createRes);

      try {
        const validateRes = await client.post('/custom-fields/validate', {
          entityType: 'sales_document',
          customData: { [fieldKey]: 'INVALID_ZONE' },
        });
        assertErrorEnvelope(validateRes, [400, 422], 'Out-of-enum select value');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('rejects duplicate (companyId, entityType, fieldKey) definition with 409 or 400', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);

      const fieldKey = runTag('dupf').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const payload = {
        companyId: client.getContext().companyId,
        entityType: 'partner',
        fieldKey,
        labelEn: 'Dup Field',
        labelAr: 'حقل مكرر',
        fieldType: 'text',
      };
      const firstRes = await client.post('/custom-fields', payload);
      assertStatus(firstRes, [200, 201], 'First custom field');
      const created = unwrapData<{ id: string }>(firstRes);

      try {
        const dupRes = await client.post('/custom-fields', payload);
        assertErrorEnvelope(dupRes, [400, 409], 'Duplicate custom field key');
      } finally {
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });

    it('isolates custom field definitions across tenant companies', async () => {
      const client = new ErpApiClient();
      await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password);
      const originalCompanyId = client.getContext().companyId;

      const fieldKey = runTag('isof').toLowerCase().replace(/[^a-z0-9_]/g, '_');
      const createRes = await client.post('/custom-fields', {
        companyId: originalCompanyId,
        entityType: 'item',
        fieldKey,
        labelEn: 'Tenant Isolated',
        labelAr: 'معزول',
        fieldType: 'text',
      });
      assertStatus(createRes, [200, 201], 'Create custom field for tenant isolation');
      const created = unwrapData<{ id: string }>(createRes);

      try {
        client.setScope({ companyId: crypto.randomUUID() });
        const res = await client.get('/custom-fields?entityType=item');
        if (res.ok) {
          const defs = unwrapData<Array<{ fieldKey: string }>>(res);
          expect(defs.some((d) => d.fieldKey === fieldKey)).toBe(false);
        } else {
          assertErrorEnvelope(res, [403, 404], 'Cross-tenant custom fields denied');
        }
      } finally {
        if (originalCompanyId) {
          client.setScope({ companyId: originalCompanyId });
        }
        await client.patch(`/custom-fields/${created.id}`, { isActive: false });
      }
    });
  },
);
