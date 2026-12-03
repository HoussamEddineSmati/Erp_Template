import { z } from 'zod';
import {
  createItemCategorySchema,
  createItemSchema,
  createPartnerSchema,
  createPriceListSchema as sharedCreatePriceListSchema,
  createUomConversionSchema as sharedCreateUomConversionSchema,
  createUomSchema,
  currencyCodeSchema,
  customDataSchema,
  isoDateSchema,
  itemTypeSchema,
  nonNegativeMoneySchema,
  paginationQuerySchema,
  partnerTypeSchema,
  positiveDecimalSchema,
  priceListTypeSchema,
  uuidSchema,
} from '@erp/shared';

export {
  createItemCategorySchema,
  createItemSchema,
  createPartnerSchema,
  createUomSchema,
};

export const createUomConversionSchema =
  sharedCreateUomConversionSchema.refine(
    (data) => data.fromUomId !== data.toUomId,
    {
      message: 'fromUomId and toUomId must differ',
      path: ['toUomId'],
    },
  );

export const updateItemCategorySchema = z
  .object({
    code: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    parentId: uuidSchema.nullable().optional(),
    inventoryAccountId: uuidSchema.nullable().optional(),
    cogsAccountId: uuidSchema.nullable().optional(),
    revenueAccountId: uuidSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const updateItemSchema = z
  .object({
    sku: z.string().trim().min(1).max(64).optional(),
    barcode: z.string().trim().max(64).nullable().optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    descriptionEn: z.string().trim().max(1000).nullable().optional(),
    descriptionAr: z.string().trim().max(1000).nullable().optional(),
    categoryId: uuidSchema.nullable().optional(),
    baseUomId: uuidSchema.optional(),
    itemType: itemTypeSchema.optional(),
    standardCost: nonNegativeMoneySchema.optional(),
    salePrice: nonNegativeMoneySchema.optional(),
    defaultTaxId: uuidSchema.nullable().optional(),
    allowNegativeStock: z.boolean().optional(),
    customData: customDataSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const updatePartnerSchema = z
  .object({
    branchId: uuidSchema.nullable().optional(),
    code: z.string().trim().min(1).max(64).optional(),
    partnerType: partnerTypeSchema.optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    taxNumber: z.string().trim().max(64).nullable().optional(),
    email: z.string().trim().email().max(160).nullable().optional(),
    phone: z.string().trim().max(64).nullable().optional(),
    addressEn: z.string().trim().max(500).nullable().optional(),
    addressAr: z.string().trim().max(500).nullable().optional(),
    arAccountId: uuidSchema.nullable().optional(),
    apAccountId: uuidSchema.nullable().optional(),
    creditLimit: nonNegativeMoneySchema.optional(),
    paymentTermsDays: z.number().int().min(0).max(3650).optional(),
    customData: customDataSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

export const refinedPriceListItemSchema = z
  .object({
    itemId: uuidSchema,
    uomId: uuidSchema,
    minQty: positiveDecimalSchema.default('1.000000'),
    unitPrice: nonNegativeMoneySchema,
    validFrom: isoDateSchema.nullable().optional(),
    validTo: isoDateSchema.nullable().optional(),
  })
  .superRefine((item, ctx) => {
    if (item.validFrom && item.validTo && item.validTo < item.validFrom) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'validTo must be on or after validFrom',
        path: ['validTo'],
      });
    }
  });

export const createPriceListSchema = sharedCreatePriceListSchema.extend({
  items: z.array(refinedPriceListItemSchema).default([]),
});

export const updatePriceListSchema = z
  .object({
    code: z.string().trim().min(1).max(32).optional(),
    nameEn: z.string().trim().min(1).max(200).optional(),
    nameAr: z.string().trim().min(1).max(200).optional(),
    currencyCode: currencyCodeSchema.optional(),
    priceListType: priceListTypeSchema.optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
    items: z.array(refinedPriceListItemSchema).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided for update',
  });

const booleanQuerySchema = z.preprocess((val) => {
  if (val === 'true' || val === true) return true;
  if (val === 'false' || val === false) return false;
  return undefined;
}, z.boolean().optional());

export const listIncludeInactiveQuerySchema = z.object({
  includeInactive: booleanQuerySchema.default(false),
});

export const listUomConversionsQuerySchema = z.object({
  fromUomId: uuidSchema.optional(),
  toUomId: uuidSchema.optional(),
  includeInactive: booleanQuerySchema.default(false),
});

export const listItemsQuerySchema = paginationQuerySchema.extend({
  categoryId: uuidSchema.optional(),
  itemType: itemTypeSchema.optional(),
  isActive: booleanQuerySchema,
});

export const listPartnersQuerySchema = paginationQuerySchema.extend({
  partnerType: partnerTypeSchema.optional(),
  branchId: uuidSchema.optional(),
  isActive: booleanQuerySchema,
});

export const listPriceListsQuerySchema = paginationQuerySchema.extend({
  priceListType: priceListTypeSchema.optional(),
  isActive: booleanQuerySchema,
});

export type CreateUomConversionInput = z.infer<typeof createUomConversionSchema>;
export type UpdateItemCategoryDto = z.infer<typeof updateItemCategorySchema>;
export type UpdateItemDto = z.infer<typeof updateItemSchema>;
export type UpdatePartnerDto = z.infer<typeof updatePartnerSchema>;
export type CreatePriceListInput = z.infer<typeof createPriceListSchema>;
export type UpdatePriceListDto = z.infer<typeof updatePriceListSchema>;
export type ListItemsQueryDto = z.infer<typeof listItemsQuerySchema>;
export type ListPartnersQueryDto = z.infer<typeof listPartnersQuerySchema>;
export type ListPriceListsQueryDto = z.infer<typeof listPriceListsQuerySchema>;
