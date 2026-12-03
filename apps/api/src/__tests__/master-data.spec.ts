import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { branches, partners, priceLists } from '@erp/database';
import { CORE_PERMISSIONS } from '@erp/shared';
import type { RequestContextData } from '../common/context/request-context';
import type { ErpDatabase } from '../common/db/drizzle.tokens';
import { REQUIRED_PERMISSIONS_KEY } from '../common/decorators/require-permissions.decorator';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import type { AuditService } from '../modules/core/audit/audit.service';
import type { CustomFieldsService } from '../modules/core/custom-fields/custom-fields.service';
import { MasterDataController } from '../modules/domains/master-data/master-data.controller';
import {
  createPriceListSchema,
  createUomConversionSchema,
} from '../modules/domains/master-data/master-data.dto';
import { MasterDataService } from '../modules/domains/master-data/master-data.service';

describe('MasterDataService & Controller (F16)', () => {
  const companyId = '11111111-1111-4111-8111-111111111111';
  const branchRydId = '22222222-2222-4222-8222-222222222222';
  const branchJedId = '33333333-3333-4333-8333-333333333333';
  const userId = '44444444-4444-4444-8444-444444444444';
  const pcsUomId = '55555555-5555-4555-8555-555555555551';
  const boxUomId = '55555555-5555-4555-8555-555555555552';
  const kgUomId = '55555555-5555-4555-8555-555555555553';
  const itemId = '66666666-6666-4666-8666-666666666661';

  const adminCtx: RequestContextData = {
    userId,
    email: 'admin@erp.local',
    companyId,
    activeBranchId: branchRydId,
    branchId: branchRydId,
    allowedBranchIds: null,
    roleIds: [],
    roles: ['ADMIN'],
    permissions: ['*:*:*'],
    effectiveScope: 'ALL',
    dataScope: 'ALL',
    locale: 'en',
    correlationId: 'corr-md',
  };

  it('validates UoM conversion DTOs (rejects self-conversion and <=0 factor) and price list validTo < validFrom', () => {
    const convPipe = new ZodValidationPipe(createUomConversionSchema);
    expect(() =>
      convPipe.transform(
        {
          fromUomId: pcsUomId,
          toUomId: pcsUomId,
          conversionFactor: '1.000000',
        },
        { type: 'body' },
      ),
    ).toThrow();

    expect(() =>
      convPipe.transform(
        {
          fromUomId: boxUomId,
          toUomId: pcsUomId,
          conversionFactor: '0.000000',
        },
        { type: 'body' },
      ),
    ).toThrow();

    const plPipe = new ZodValidationPipe(createPriceListSchema);
    expect(() =>
      plPipe.transform(
        {
          code: 'PL-BAD',
          nameEn: 'Bad Dates',
          nameAr: 'تاريخ غير صالح',
          currencyCode: 'SAR',
          priceListType: 'SALES',
          items: [
            {
              itemId,
              uomId: pcsUomId,
              minQty: '1.000000',
              unitPrice: '100.0000',
              validFrom: '2026-12-01',
              validTo: '2026-01-01',
            },
          ],
        },
        { type: 'body' },
      ),
    ).toThrow();
  });

  it('converts quantities and unit costs across base, direct, and inverse UoM conversions using decimal.js and rejects unmapped UoMs with 422', async () => {
    let selectCall = 0;
    let directRow: Array<{ conversionFactor: string }> = [];
    let inverseRow: Array<{ conversionFactor: string }> = [];

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              selectCall += 1;
              if (selectCall === 1) {
                return [
                  {
                    id: itemId,
                    companyId,
                    sku: 'ITEM-001',
                    baseUomId: pcsUomId,
                    itemType: 'STOCK',
                  },
                ];
              }
              if (selectCall === 2) {
                return directRow;
              }
              return inverseRow;
            }),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      { validateCustomData: vi.fn(async (_tx, _c, _e, d) => d) } as unknown as CustomFieldsService,
    );

    // Same UoM
    selectCall = 0;
    const sameRes = await service.convertToBaseQty(mockDb, {
      companyId,
      itemId,
      uomId: pcsUomId,
      qty: '5.000000',
      unitCost: '100.0000',
    });
    expect(sameRes).toEqual({
      baseUomId: pcsUomId,
      baseQty: '5.000000',
      baseUnitCost: '100.0000',
      conversionFactor: '1.000000',
    });

    // Direct BOX -> PCS (x12): 2 BOX @ 1200.0000 => 24.000000 PCS @ 100.0000
    selectCall = 0;
    directRow = [{ conversionFactor: '12.000000' }];
    inverseRow = [];
    const directRes = await service.convertToBaseQty(mockDb, {
      companyId,
      itemId,
      uomId: boxUomId,
      qty: '2.000000',
      unitCost: '1200.0000',
    });
    expect(directRes).toEqual({
      baseUomId: pcsUomId,
      baseQty: '24.000000',
      baseUnitCost: '100.0000',
      conversionFactor: '12.000000',
    });

    // Inverse lookup: PCS -> BOX when only BOX -> PCS (12x) is configured
    selectCall = 0;
    directRow = [];
    inverseRow = [{ conversionFactor: '12.000000' }];
    const inverseRes = await service.convertToBaseQty(mockDb, {
      companyId,
      itemId,
      uomId: boxUomId,
      qty: '24.000000',
      unitCost: '100.0000',
    });
    expect(inverseRes.baseQty).toBe('2.000000');
    expect(inverseRes.baseUnitCost).toBe('1200.0000');

    // Unmapped KG -> PCS throws 422
    selectCall = 0;
    directRow = [];
    inverseRow = [];
    await expect(
      service.convertToBaseQty(mockDb, {
        companyId,
        itemId,
        uomId: kgUomId,
        qty: '1.000000',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('rejects duplicate SKU with 409, validates customData via CustomFieldsService, and logs audit on createItem', async () => {
    const validateCustomData = vi.fn(async (_tx, _c, _e, d) => d);
    const auditLog = vi.fn(async () => ({}));

    // Duplicate SKU -> 409
    const dupDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [{ id: itemId }]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const dupSvc = new MasterDataService(
      dupDb,
      { log: auditLog } as unknown as AuditService,
      { validateCustomData } as unknown as CustomFieldsService,
    );

    await expect(
      dupSvc.createItem(adminCtx, {
        sku: 'ITEM-001',
        nameEn: 'Dup',
        nameAr: 'مكرر',
        baseUomId: pcsUomId,
        itemType: 'STOCK',
        standardCost: '10.0000',
        salePrice: '20.0000',
        allowNegativeStock: false,
        customData: {},
      }),
    ).rejects.toThrow(ConflictException);

    // Clean create -> validates customData ('item') & writes audit
    let selectSeq = 0;
    const cleanDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              selectSeq += 1;
              // 1st select checks duplicate SKU -> []; 2nd select checks baseUomId -> exists
              return selectSeq === 1 ? [] : [{ id: pcsUomId }];
            }),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: Record<string, unknown>) => ({
              returning: vi.fn(async () => [{ id: itemId, ...vals }]),
            })),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const cleanSvc = new MasterDataService(
      cleanDb,
      { log: auditLog } as unknown as AuditService,
      { validateCustomData } as unknown as CustomFieldsService,
    );

    const created = await cleanSvc.createItem(adminCtx, {
      sku: 'ITEM-NEW',
      nameEn: 'New Router',
      nameAr: 'راوتر',
      baseUomId: pcsUomId,
      itemType: 'STOCK',
      standardCost: '100.0000',
      salePrice: '150.0000',
      allowNegativeStock: false,
      customData: { warrantyMonths: 12 },
    });

    expect(created.sku).toBe('ITEM-NEW');
    expect(validateCustomData).toHaveBeenCalledWith(
      expect.anything(),
      companyId,
      'item',
      { warrantyMonths: 12 },
    );
    expect(auditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        companyId,
        entityType: 'item',
        action: 'CREATE',
      }),
    );
  });

  it('enforces BRANCH scope on partner read/update and soft-deactivates partners via isActive=false', async () => {
    const partnerId = '77777777-7777-4777-8777-777777777771';
    const validateCustomData = vi.fn(async (_tx, _c, _e, d) => d);
    const auditLog = vi.fn(async () => ({}));

    const existingPartner = {
      id: partnerId,
      companyId,
      branchId: branchRydId,
      code: 'CUST-RYD',
      partnerType: 'CUSTOMER',
      nameEn: 'Riyadh Client',
      nameAr: 'عميل الرياض',
      isActive: true,
    };

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [existingPartner]),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          update: vi.fn(() => ({
            set: vi.fn((vals: Record<string, unknown>) => ({
              where: vi.fn(() => ({
                returning: vi.fn(async () => [{ ...existingPartner, ...vals }]),
              })),
            })),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: auditLog } as unknown as AuditService,
      { validateCustomData } as unknown as CustomFieldsService,
    );

    const jedCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      activeBranchId: branchJedId,
      branchId: branchJedId,
      allowedBranchIds: [branchJedId],
    };

    await expect(service.getPartnerById(jedCtx, partnerId)).rejects.toThrow(
      ForbiddenException,
    );

    const deactivated = await service.updatePartner(adminCtx, partnerId, {
      isActive: false,
    });
    expect(deactivated?.isActive).toBe(false);
    expect(auditLog).toHaveBeenCalledTimes(1);
  });

  it('resolves tiered price list unitPrice by minQty and falls back to item default', async () => {
    const plId = '88888888-8888-4888-8888-888888888881';
    const itemRecord = {
      id: itemId,
      companyId,
      baseUomId: pcsUomId,
      salePrice: '150.0000',
      standardCost: '80.0000',
    };

    const tierRows = [
      {
        priceListId: plId,
        itemId,
        uomId: pcsUomId,
        minQty: '10.000000',
        unitPrice: '110.0000',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
      },
      {
        priceListId: plId,
        itemId,
        uomId: pcsUomId,
        minQty: '1.000000',
        unitPrice: '130.0000',
        validFrom: '2026-01-01',
        validTo: '2026-12-31',
      },
    ];

    let selectCount = 0;
    const headerRow = {
      id: plId,
      code: 'PL-TIER',
      priceListType: 'SALES',
      currencyCode: 'SAR',
      isActive: true,
    };
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              if (table === priceLists) {
                return [headerRow];
              }
              selectCount += 1;
              if (selectCount === 1) return [itemRecord];
              return [];
            }),
            orderBy: vi.fn(async () => tierRows),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      { validateCustomData: vi.fn() } as unknown as CustomFieldsService,
    );

    const tierMatch = await service.resolveItemUnitPrice(mockDb, {
      companyId,
      priceListId: plId,
      priceListType: 'SALES',
      itemId,
      uomId: pcsUomId,
      qty: '12.000000',
      date: '2026-06-15',
    });
    expect(tierMatch).toEqual({
      unitPrice: '110.0000',
      source: 'PRICE_LIST',
      priceListId: plId,
    });

    // Expired date falls back to item.salePrice
    selectCount = 0;
    const fallback = await service.resolveItemUnitPrice(mockDb, {
      companyId,
      priceListId: plId,
      priceListType: 'SALES',
      itemId,
      uomId: pcsUomId,
      qty: '12.000000',
      date: '2027-02-01',
    });
    expect(fallback).toEqual({
      unitPrice: '150.0000',
      source: 'ITEM_DEFAULT',
    });
  });

  it('prevents self-parent cycles on updateCategory and enforces controller permissions', async () => {
    const catId = '99999999-9999-4999-8999-999999999991';
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [
              { id: catId, companyId, code: 'CAT-1', isActive: true },
            ]),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      { validateCustomData: vi.fn() } as unknown as CustomFieldsService,
    );

    await expect(
      service.updateCategory(adminCtx, catId, { parentId: catId }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Cross-company missing item throws 404
    const emptyDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => []),
          })),
        })),
      })),
    } as unknown as ErpDatabase;
    const emptySvc = new MasterDataService(
      emptyDb,
      { log: vi.fn() } as unknown as AuditService,
      { validateCustomData: vi.fn() } as unknown as CustomFieldsService,
    );
    await expect(emptySvc.getItemById(adminCtx, itemId)).rejects.toThrow(
      NotFoundException,
    );

    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        MasterDataController.prototype.createItem,
      ),
    ).toEqual([CORE_PERMISSIONS.masterData.itemManage]);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        MasterDataController.prototype.createPartner,
      ),
    ).toEqual([CORE_PERMISSIONS.masterData.partnerManage]);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        MasterDataController.prototype.createPriceList,
      ),
    ).toEqual([CORE_PERMISSIONS.masterData.priceListManage]);
  });

  it('rejects BRANCH and OWN scope creating/updating branchId=null partners (403) while allowing COMPANY/ALL scope', async () => {
    const partnerId = '77777777-7777-4777-8777-777777777772';
    let partnerRecord: {
      id: string;
      companyId: string;
      branchId: string | null;
      code: string;
      partnerType: string;
      nameEn: string;
      nameAr: string;
      isActive: boolean;
    } = {
      id: partnerId,
      companyId,
      branchId: null,
      code: 'CUST-GLOBAL',
      partnerType: 'CUSTOMER',
      nameEn: 'Global Client',
      nameAr: 'عميل عام',
      isActive: true,
    };

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              if (table === partners) {
                return partnerRecord ? [partnerRecord] : [];
              }
              if (table === branches) {
                return [{ id: branchRydId }];
              }
              return [];
            }),
          })),
        })),
      })),
      transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          insert: vi.fn(() => ({
            values: vi.fn((vals: Record<string, unknown>) => ({
              returning: vi.fn(async () => [{ id: partnerId, ...vals }]),
            })),
          })),
          update: vi.fn(() => ({
            set: vi.fn((vals: Record<string, unknown>) => ({
              where: vi.fn(() => ({
                returning: vi.fn(async () => [{ ...partnerRecord, ...vals }]),
              })),
            })),
          })),
        };
        return fn(tx);
      }),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: vi.fn(async () => ({})) } as unknown as AuditService,
      { validateCustomData: vi.fn(async (_tx, _c, _e, d) => d) } as unknown as CustomFieldsService,
    );

    const branchCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'BRANCH',
      dataScope: 'BRANCH',
      activeBranchId: branchRydId,
      branchId: branchRydId,
      allowedBranchIds: [branchRydId],
    };

    const ownCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'OWN',
      dataScope: 'OWN',
      activeBranchId: branchRydId,
      branchId: branchRydId,
      allowedBranchIds: [branchRydId],
    };

    const companyCtx: RequestContextData = {
      ...adminCtx,
      effectiveScope: 'COMPANY',
      dataScope: 'COMPANY',
      allowedBranchIds: null,
    };

    const createPayload = {
      code: 'CUST-NULL',
      partnerType: 'CUSTOMER' as const,
      nameEn: 'Null Branch Partner',
      nameAr: 'شريك بدون فرع',
      branchId: null,
      creditLimit: '0.0000',
      paymentTermsDays: 0,
      customData: {},
    };

    // BRANCH & OWN cannot create explicit branchId: null partners
    await expect(service.createPartner(branchCtx, createPayload)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(service.createPartner(ownCtx, createPayload)).rejects.toThrow(
      ForbiddenException,
    );

    // BRANCH cannot update an existing company-wide (branchId: null) partner
    await expect(
      service.updatePartner(branchCtx, partnerId, { nameEn: 'Tampered' }),
    ).rejects.toThrow(ForbiddenException);

    // BRANCH cannot clear branchId to null on a branch-owned partner
    partnerRecord = {
      ...partnerRecord,
      branchId: branchRydId,
      code: 'CUST-RYD-2',
    };
    await expect(
      service.updatePartner(branchCtx, partnerId, { branchId: null }),
    ).rejects.toThrow(ForbiddenException);

    // COMPANY and ALL scopes succeed creating/updating branchId: null partners
    // (Return [] on duplicate code check by temporarily shadowing partners select)
    const cleanCreateDb = {
      ...mockDb,
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => []),
          })),
        })),
      })),
    } as unknown as ErpDatabase;
    const cleanSvc = new MasterDataService(
      cleanCreateDb,
      { log: vi.fn(async () => ({})) } as unknown as AuditService,
      { validateCustomData: vi.fn(async (_tx, _c, _e, d) => d) } as unknown as CustomFieldsService,
    );

    const createdCompany = await cleanSvc.createPartner(
      companyCtx,
      createPayload,
    );
    expect(createdCompany.branchId).toBeNull();

    const createdAll = await cleanSvc.createPartner(adminCtx, createPayload);
    expect(createdAll.branchId).toBeNull();

    const updatedByCompany = await service.updatePartner(companyCtx, partnerId, {
      branchId: null,
    });
    expect(updatedByCompany?.branchId).toBeNull();
  });

  it('validates explicit priceListId ownership, active status, type, and currency in resolveItemUnitPrice', async () => {
    const plId = '88888888-8888-4888-8888-888888888882';
    const itemRecord = {
      id: itemId,
      companyId,
      baseUomId: pcsUomId,
      salePrice: '150.0000',
      standardCost: '80.0000',
    };

    let priceListHeaderResult: Array<{
      id: string;
      code: string;
      priceListType: string;
      currencyCode: string;
      isActive: boolean;
    }> = [];

    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn((table: unknown) => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => {
              if (table === priceLists) {
                return priceListHeaderResult;
              }
              return [itemRecord];
            }),
            orderBy: vi.fn(async () => []),
          })),
        })),
      })),
    } as unknown as ErpDatabase;

    const service = new MasterDataService(
      mockDb,
      { log: vi.fn() } as unknown as AuditService,
      { validateCustomData: vi.fn() } as unknown as CustomFieldsService,
    );

    // Missing / foreign-company priceListId -> 404 NotFoundException
    priceListHeaderResult = [];
    await expect(
      service.resolveItemUnitPrice(mockDb, {
        companyId,
        priceListId: plId,
        priceListType: 'SALES',
        itemId,
        qty: '1.000000',
        date: '2026-06-15',
      }),
    ).rejects.toThrow(NotFoundException);

    // Inactive priceListId -> 422 UnprocessableEntityException
    priceListHeaderResult = [
      {
        id: plId,
        code: 'PL-INACTIVE',
        priceListType: 'SALES',
        currencyCode: 'SAR',
        isActive: false,
      },
    ];
    await expect(
      service.resolveItemUnitPrice(mockDb, {
        companyId,
        priceListId: plId,
        priceListType: 'SALES',
        itemId,
        qty: '1.000000',
        date: '2026-06-15',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Wrong priceListType (PURCHASE vs SALES) -> 422
    priceListHeaderResult = [
      {
        id: plId,
        code: 'PL-PURCH',
        priceListType: 'PURCHASE',
        currencyCode: 'SAR',
        isActive: true,
      },
    ];
    await expect(
      service.resolveItemUnitPrice(mockDb, {
        companyId,
        priceListId: plId,
        priceListType: 'SALES',
        itemId,
        qty: '1.000000',
        date: '2026-06-15',
      }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Mismatched currencyCode -> 422
    priceListHeaderResult = [
      {
        id: plId,
        code: 'PL-SAR',
        priceListType: 'SALES',
        currencyCode: 'SAR',
        isActive: true,
      },
    ];
    await expect(
      service.resolveItemUnitPrice(mockDb, {
        companyId,
        priceListId: plId,
        priceListType: 'SALES',
        currencyCode: 'USD',
        itemId,
        qty: '1.000000',
        date: '2026-06-15',
      }),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});
