import { z } from 'zod';
import {
  currencyCodeSchema,
  customDataSchema,
  isoDateSchema,
  nonNegativeMoneySchema,
  positiveDecimalSchema,
  uuidSchema,
  MAX_PRICE_LIST_ITEMS,
} from './common.dto';

export const createUomSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().min(1).max(120),
  isBase: z.boolean().default(false),
});

export const createUomConversionSchema = z.object({
  fromUomId: uuidSchema,
  toUomId: uuidSchema,
  conversionFactor: positiveDecimalSchema,
});

export const createItemCategorySchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  parentId: uuidSchema.nullable().optional(),
  inventoryAccountId: uuidSchema.nullable().optional(),
  cogsAccountId: uuidSchema.nullable().optional(),
  revenueAccountId: uuidSchema.nullable().optional(),
});

export const itemTypeSchema = z.enum(['STOCK', 'SERVICE']);

export const createItemSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  barcode: z.string().trim().max(64).optional(),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  descriptionEn: z.string().trim().max(1000).optional(),
  descriptionAr: z.string().trim().max(1000).optional(),
  categoryId: uuidSchema.nullable().optional(),
  baseUomId: uuidSchema,
  itemType: itemTypeSchema.default('STOCK'),
  standardCost: nonNegativeMoneySchema.default('0.0000'),
  salePrice: nonNegativeMoneySchema.default('0.0000'),
  defaultTaxId: uuidSchema.nullable().optional(),
  allowNegativeStock: z.boolean().default(false),
  customData: customDataSchema,
});

export const partnerTypeSchema = z.enum(['CUSTOMER', 'SUPPLIER', 'BOTH']);

export const createPartnerSchema = z.object({
  branchId: uuidSchema.nullable().optional(),
  code: z.string().trim().min(1).max(64),
  partnerType: partnerTypeSchema,
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  taxNumber: z.string().trim().max(64).optional(),
  email: z.string().trim().email().max(160).optional(),
  phone: z.string().trim().max(64).optional(),
  addressEn: z.string().trim().max(500).optional(),
  addressAr: z.string().trim().max(500).optional(),
  arAccountId: uuidSchema.nullable().optional(),
  apAccountId: uuidSchema.nullable().optional(),
  creditLimit: nonNegativeMoneySchema.default('0.0000'),
  paymentTermsDays: z.number().int().min(0).max(3650).default(30),
  customData: customDataSchema,
});

export const priceListTypeSchema = z.enum(['SALES', 'PURCHASE']);

export const priceListItemInputSchema = z.object({
  itemId: uuidSchema,
  uomId: uuidSchema,
  minQty: positiveDecimalSchema.default('1.000000'),
  unitPrice: nonNegativeMoneySchema,
  validFrom: isoDateSchema.nullable().optional(),
  validTo: isoDateSchema.nullable().optional(),
});

export const createPriceListSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(200),
  nameAr: z.string().trim().min(1).max(200),
  currencyCode: currencyCodeSchema.default('SAR'),
  priceListType: priceListTypeSchema.default('SALES'),
  isDefault: z.boolean().default(false),
  items: z.array(priceListItemInputSchema).max(MAX_PRICE_LIST_ITEMS).default([]),
});

export type CreateUomDto = z.infer<typeof createUomSchema>;
export type CreateUomConversionDto = z.infer<typeof createUomConversionSchema>;
export type CreateItemCategoryDto = z.infer<typeof createItemCategorySchema>;
export type CreateItemDto = z.infer<typeof createItemSchema>;
export type CreatePartnerDto = z.infer<typeof createPartnerSchema>;
export type CreatePriceListDto = z.infer<typeof createPriceListSchema>;
