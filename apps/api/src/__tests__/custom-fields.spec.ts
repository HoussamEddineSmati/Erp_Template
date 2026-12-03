import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import type { AuditService } from '../modules/core/audit/audit.service';
import {
  CustomFieldsService,
  type CustomFieldType,
} from '../modules/core/custom-fields/custom-fields.service';

interface MockCustomFieldDef {
  id: string;
  companyId: string;
  entityType: string;
  fieldKey: string;
  fieldType: CustomFieldType;
  labelEn: string;
  labelAr: string;
  isRequired: boolean;
  validationRules: Record<string, unknown>;
  sortOrder: number;
  isActive: boolean;
}

function createCustomFieldsHarness(defs: MockCustomFieldDef[]) {
  const mockDb = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => defs.filter((d) => d.isActive)),
        })),
      })),
    })),
  } as unknown as ErpDatabase;

  const service = new CustomFieldsService(
    mockDb,
    { log: vi.fn() } as unknown as AuditService,
  );

  return { service, mockDb };
}

describe('CustomFieldsService (F13)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';

  const baseDefs: MockCustomFieldDef[] = [
    {
      id: 'cf-text',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'po_ref',
      fieldType: 'TEXT',
      labelEn: 'PO Ref',
      labelAr: 'مرجع الطلب',
      isRequired: true,
      validationRules: { minLength: 3, maxLength: 20, pattern: '^[A-Z0-9-]+$' },
      sortOrder: 1,
      isActive: true,
    },
    {
      id: 'cf-num',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'warranty_months',
      fieldType: 'NUMBER',
      labelEn: 'Warranty Months',
      labelAr: 'أشهر الضمان',
      isRequired: false,
      validationRules: { integerOnly: true, min: 1, max: 60 },
      sortOrder: 2,
      isActive: true,
    },
    {
      id: 'cf-dec',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'freight_weight',
      fieldType: 'DECIMAL',
      labelEn: 'Freight Weight',
      labelAr: 'وزن الشحن',
      isRequired: false,
      validationRules: { min: '0.001', max: '10000' },
      sortOrder: 3,
      isActive: true,
    },
    {
      id: 'cf-date',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'delivery_target',
      fieldType: 'DATE',
      labelEn: 'Target Delivery Date',
      labelAr: 'تاريخ التسليم المستهدف',
      isRequired: false,
      validationRules: {},
      sortOrder: 4,
      isActive: true,
    },
    {
      id: 'cf-bool',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'is_urgent',
      fieldType: 'BOOLEAN',
      labelEn: 'Urgent',
      labelAr: 'عاجل',
      isRequired: false,
      validationRules: {},
      sortOrder: 5,
      isActive: true,
    },
    {
      id: 'cf-sel',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'delivery_zone',
      fieldType: 'SELECT',
      labelEn: 'Delivery Zone',
      labelAr: 'منطقة التوصيل',
      isRequired: false,
      validationRules: { options: ['CENTRAL', 'WEST', 'EAST'] },
      sortOrder: 6,
      isActive: true,
    },
    {
      id: 'cf-inactive',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'legacy_flag',
      fieldType: 'TEXT',
      labelEn: 'Legacy Flag',
      labelAr: 'حقل قديم',
      isRequired: true,
      validationRules: {},
      sortOrder: 7,
      isActive: false,
    },
  ];

  it('validates all 6 types (TEXT, NUMBER, DECIMAL, DATE, BOOLEAN, SELECT) via 3-arg and 4-arg overloads', async () => {
    const { service, mockDb } = createCustomFieldsHarness(baseDefs);

    const payload = {
      po_ref: 'PO-2026-01',
      warranty_months: 24,
      freight_weight: '125.5000',
      delivery_target: '2026-12-15',
      is_urgent: true,
      delivery_zone: 'CENTRAL',
    };

    const res3 = await service.validateCustomData(
      companyId,
      'sales_document',
      payload,
    );
    const res4 = await service.validateCustomData(
      mockDb,
      companyId,
      'sales_document',
      payload,
    );

    expect(res3).toEqual(payload);
    expect(res4).toEqual(payload);
  });

  it('rejects missing required fields, unknown/inactive keys, and non-object inputs', async () => {
    const { service } = createCustomFieldsHarness(baseDefs);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {}),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-1',
        unknown_key: 'abc',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-1',
        legacy_flag: 'cannot-use-inactive',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(
        companyId,
        'sales_document',
        ['not-an-object'] as unknown as Record<string, unknown>,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects invalid type/range/calendar/enum values across all field types', async () => {
    const { service } = createCustomFieldsHarness(baseDefs);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'bad lowercase',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-100',
        warranty_months: 12.5,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-100',
        freight_weight: 'not-a-decimal',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-100',
        delivery_target: '2026-02-30',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-100',
        is_urgent: 'yes',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.validateCustomData(companyId, 'sales_document', {
        po_ref: 'PO-100',
        delivery_zone: 'NORTH',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects empty SELECT options and invalid regex patterns cleanly with BadRequestException', async () => {
    const emptySelectHarness = createCustomFieldsHarness([
      {
        id: 'cf-empty-sel',
        companyId,
        entityType: 'sales_document',
        fieldKey: 'empty_sel',
        fieldType: 'SELECT',
        labelEn: 'Empty Select',
        labelAr: 'قائمة فارغة',
        isRequired: false,
        validationRules: { options: [] },
        sortOrder: 1,
        isActive: true,
      },
    ]);

    await expect(
      emptySelectHarness.service.validateCustomData(companyId, 'sales_document', {
        empty_sel: 'ANY_VALUE',
      }),
    ).rejects.toThrow(BadRequestException);

    const badRegexHarness = createCustomFieldsHarness([
      {
        id: 'cf-bad-regex',
        companyId,
        entityType: 'sales_document',
        fieldKey: 'bad_regex',
        fieldType: 'TEXT',
        labelEn: 'Bad Regex',
        labelAr: 'تعبير غير صالح',
        isRequired: false,
        validationRules: { pattern: '[unclosed' },
        sortOrder: 1,
        isActive: true,
      },
    ]);

    await expect(
      badRegexHarness.service.validateCustomData(companyId, 'sales_document', {
        bad_regex: 'abc',
      }),
    ).rejects.toThrow(BadRequestException);

    const ctx: RequestContextData = {
      userId: '44444444-4444-4444-8444-444444444444',
      email: 'admin@erp.local',
      companyId,
      activeBranchId: null,
      branchId: null,
      allowedBranchIds: null,
      roleIds: [],
      roles: ['ADMIN'],
      permissions: ['*:*:*'],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
      locale: 'en',
      correlationId: 'corr-cf',
    };

    const existingSelectRow: MockCustomFieldDef = {
      id: 'cf-existing-sel',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'zone',
      fieldType: 'SELECT',
      labelEn: 'Zone',
      labelAr: 'المنطقة',
      isRequired: false,
      validationRules: { options: ['A'] },
      sortOrder: 1,
      isActive: true,
    };

    const mockCrudDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [existingSelectRow]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const crudService = new CustomFieldsService(mockCrudDb, {
      log: vi.fn(),
    } as unknown as AuditService);

    await expect(
      crudService.createDefinition(ctx, {
        entityType: 'sales_document',
        fieldKey: 'new_sel',
        fieldType: 'SELECT',
        labelEn: 'New Select',
        labelAr: 'قائمة',
        isRequired: false,
        validationRules: { options: [] },
        sortOrder: 1,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      crudService.createDefinition(ctx, {
        entityType: 'sales_document',
        fieldKey: 'new_txt',
        fieldType: 'TEXT',
        labelEn: 'New Text',
        labelAr: 'نص',
        isRequired: false,
        validationRules: { pattern: '[unclosed' },
        sortOrder: 2,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      crudService.updateDefinition(ctx, 'cf-existing-sel', {
        options: [],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects invalid validationRules on createDefinition/updateDefinition and handles corrupt DB min/max with 400 BadRequestException', async () => {
    const ctx: RequestContextData = {
      userId: '44444444-4444-4444-8444-444444444444',
      email: 'admin@erp.local',
      companyId,
      activeBranchId: null,
      branchId: null,
      allowedBranchIds: null,
      roleIds: [],
      roles: ['ADMIN'],
      permissions: ['*:*:*'],
      effectiveScope: 'ALL',
      dataScope: 'ALL',
      locale: 'en',
      correlationId: 'corr-cf-rules',
    };

    const existingNumberRow: MockCustomFieldDef = {
      id: 'cf-existing-num',
      companyId,
      entityType: 'sales_document',
      fieldKey: 'qty_limit',
      fieldType: 'NUMBER',
      labelEn: 'Qty Limit',
      labelAr: 'حد الكمية',
      isRequired: false,
      validationRules: { min: 1, max: 10 },
      sortOrder: 1,
      isActive: true,
    };

    const mockCrudDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [existingNumberRow]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const crudService = new CustomFieldsService(mockCrudDb, {
      log: vi.fn(),
    } as unknown as AuditService);

    const invalidCreateCases: Array<{
      fieldType: CustomFieldType;
      validationRules: Record<string, unknown>;
    }> = [
      { fieldType: 'NUMBER', validationRules: { min: 'not-a-number' } },
      { fieldType: 'NUMBER', validationRules: { max: null } },
      { fieldType: 'NUMBER', validationRules: { min: {} } },
      { fieldType: 'NUMBER', validationRules: { min: 10, max: 5 } },
      { fieldType: 'NUMBER', validationRules: { integerOnly: 'yes' } },
      { fieldType: 'DECIMAL', validationRules: { min: 'not-a-number' } },
      { fieldType: 'DECIMAL', validationRules: { min: 100, max: 50 } },
      { fieldType: 'TEXT', validationRules: { minLength: -1 } },
      { fieldType: 'TEXT', validationRules: { minLength: 1.5 } },
      { fieldType: 'TEXT', validationRules: { minLength: '3' } },
      { fieldType: 'TEXT', validationRules: { minLength: Number.NaN } },
      { fieldType: 'TEXT', validationRules: { minLength: 10, maxLength: 5 } },
      { fieldType: 'SELECT', validationRules: { options: ['A', ''] } },
      { fieldType: 'SELECT', validationRules: { options: ['A', 123] } },
    ];

    for (const [idx, testCase] of invalidCreateCases.entries()) {
      await expect(
        crudService.createDefinition(ctx, {
          entityType: 'sales_document',
          fieldKey: `bad_field_${idx}`,
          fieldType: testCase.fieldType,
          labelEn: 'Bad',
          labelAr: 'سيء',
          isRequired: false,
          validationRules: testCase.validationRules,
          sortOrder: idx,
        }),
      ).rejects.toThrow(BadRequestException);
    }

    await expect(
      crudService.updateDefinition(ctx, 'cf-existing-num', {
        validationRules: { min: 'not-a-number' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      crudService.updateDefinition(ctx, 'cf-existing-num', {
        validationRules: { min: 20, max: 10 },
      }),
    ).rejects.toThrow(BadRequestException);

    // Pre-existing corrupt DB row must throw BadRequestException (400), not plain Error (500)
    const corruptNumberHarness = createCustomFieldsHarness([
      {
        id: 'cf-corrupt-num',
        companyId,
        entityType: 'sales_document',
        fieldKey: 'corrupt_num',
        fieldType: 'NUMBER',
        labelEn: 'Corrupt Num',
        labelAr: 'رقم تالف',
        isRequired: false,
        validationRules: { min: 'bad' },
        sortOrder: 1,
        isActive: true,
      },
    ]);
    await expect(
      corruptNumberHarness.service.validateCustomData(
        companyId,
        'sales_document',
        { corrupt_num: 5 },
      ),
    ).rejects.toThrow(BadRequestException);

    const corruptDecimalHarness = createCustomFieldsHarness([
      {
        id: 'cf-corrupt-dec',
        companyId,
        entityType: 'sales_document',
        fieldKey: 'corrupt_dec',
        fieldType: 'DECIMAL',
        labelEn: 'Corrupt Dec',
        labelAr: 'عشري تالف',
        isRequired: false,
        validationRules: { max: 'invalid-dec' },
        sortOrder: 1,
        isActive: true,
      },
    ]);
    await expect(
      corruptDecimalHarness.service.validateCustomData(
        companyId,
        'sales_document',
        { corrupt_dec: '10.00' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports allowUnknownKeys: true while keeping default closed-world rejection and strict validation on active definitions', async () => {
    const emptyHarness = createCustomFieldsHarness([]);
    await expect(
      emptyHarness.service.validateCustomData(companyId, 'sales_document', {
        projectRef: 'PRJ-001',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      emptyHarness.service.validateCustomData(
        companyId,
        'sales_document',
        { projectRef: 'PRJ-001' },
        { allowUnknownKeys: false },
      ),
    ).rejects.toThrow(BadRequestException);

    const passedEmpty = await emptyHarness.service.validateCustomData(
      companyId,
      'sales_document',
      { projectRef: 'PRJ-001' },
      { allowUnknownKeys: true },
    );
    expect(passedEmpty).toEqual({ projectRef: 'PRJ-001' });

    const { service, mockDb } = createCustomFieldsHarness(baseDefs);
    const validWithExtra3 = await service.validateCustomData(
      companyId,
      'sales_document',
      { po_ref: 'PO-2026-99', projectRef: 'PRJ-99' },
      { allowUnknownKeys: true },
    );
    expect(validWithExtra3).toEqual({
      po_ref: 'PO-2026-99',
      projectRef: 'PRJ-99',
    });

    const validWithExtra4 = await service.validateCustomData(
      mockDb,
      companyId,
      'sales_document',
      { po_ref: 'PO-2026-99', siteCode: 'RYD-01' },
      { allowUnknownKeys: true },
    );
    expect(validWithExtra4).toEqual({
      po_ref: 'PO-2026-99',
      siteCode: 'RYD-01',
    });

    // Required active definitions still throw even with allowUnknownKeys: true
    await expect(
      service.validateCustomData(
        mockDb,
        companyId,
        'sales_document',
        { projectRef: 'PRJ-99' },
        { allowUnknownKeys: true },
      ),
    ).rejects.toThrow(BadRequestException);

    // Invalid types on active definitions still throw even with allowUnknownKeys: true
    await expect(
      service.validateCustomData(
        mockDb,
        companyId,
        'sales_document',
        { po_ref: 'PO-2026-99', delivery_zone: 'INVALID', projectRef: 'PRJ-99' },
        { allowUnknownKeys: true },
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
