import { pickLocalized, type ErpDictionary, type Locale } from './i18n';
import type { FieldLookup, ResourceField } from './resource-form';

function nameLookup(locale: Locale, path: string, codeKey = 'code'): FieldLookup {
  return {
    path,
    getLabel: (row) =>
      `${String(row[codeKey] ?? '')} — ${pickLocalized(
        locale,
        row.nameEn as string | undefined,
        row.nameAr as string | undefined,
      )}`,
  };
}

export const LOOKUP_PAGE_SIZE = 200;

export function partnerFields(locale: Locale, dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    {
      key: 'partnerType',
      label: p.partnerType,
      type: 'select',
      required: true,
      options: [
        { value: 'CUSTOMER', label: p.typeCustomer },
        { value: 'SUPPLIER', label: p.typeSupplier },
        { value: 'BOTH', label: p.typeBoth },
      ],
    },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'taxNumber', label: p.taxNumber, type: 'text', ltr: true, nullable: true },
    { key: 'email', label: p.email, type: 'email', ltr: true, nullable: true },
    { key: 'phone', label: p.phone, type: 'text', ltr: true, nullable: true },
    {
      key: 'creditLimit',
      label: p.creditLimit,
      type: 'decimal',
      money: true,
      defaultValue: '0.0000',
    },
    {
      key: 'paymentTermsDays',
      label: p.paymentTermsDays,
      type: 'integer',
      defaultValue: '30',
    },
    { key: 'addressEn', label: p.addressEn, type: 'textarea', nullable: true },
    { key: 'addressAr', label: p.addressAr, type: 'textarea', nullable: true },
    { key: 'isActive', label: dict.common.active, type: 'checkbox', editOnly: true },
  ];
}

export function itemFields(locale: Locale, dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'sku', label: dict.fields.sku, type: 'text', required: true, ltr: true },
    { key: 'barcode', label: p.barcode, type: 'text', ltr: true, nullable: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    {
      key: 'itemType',
      label: p.itemType,
      type: 'select',
      required: true,
      defaultValue: 'STOCK',
      options: [
        { value: 'STOCK', label: p.typeStock },
        { value: 'SERVICE', label: p.typeService },
      ],
    },
    {
      key: 'baseUomId',
      label: p.baseUom,
      type: 'select',
      required: true,
      lookup: nameLookup(locale, '/master-data/uoms'),
    },
    {
      key: 'categoryId',
      label: p.category,
      type: 'select',
      nullable: true,
      lookup: nameLookup(locale, '/master-data/categories'),
    },
    {
      key: 'defaultTaxId',
      label: dict.fields.taxRate,
      type: 'select',
      nullable: true,
      lookup: nameLookup(locale, '/accounting/tax-rates'),
    },
    { key: 'standardCost', label: p.standardCost, type: 'decimal', money: true, defaultValue: '0.0000' },
    { key: 'salePrice', label: p.salePrice, type: 'decimal', money: true, defaultValue: '0.0000' },
    { key: 'descriptionEn', label: dict.fields.notes + ' (EN)', type: 'textarea', nullable: true },
    { key: 'descriptionAr', label: dict.fields.notes + ' (AR)', type: 'textarea', nullable: true },
    { key: 'allowNegativeStock', label: p.allowNegativeStock, type: 'checkbox' },
    { key: 'isActive', label: dict.common.active, type: 'checkbox', editOnly: true },
  ];
}

export function categoryFields(locale: Locale, dict: ErpDictionary): ResourceField[] {
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    {
      key: 'parentId',
      label: dict.pages.parentCategory,
      type: 'select',
      nullable: true,
      lookup: nameLookup(locale, '/master-data/categories'),
    },
    { key: 'isActive', label: dict.common.active, type: 'checkbox', editOnly: true },
  ];
}

export function uomFields(dict: ErpDictionary): ResourceField[] {
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'isBase', label: dict.pages.isBase, type: 'checkbox' },
  ];
}

export function priceListFields(dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    {
      key: 'currencyCode',
      label: dict.fields.currency,
      type: 'text',
      required: true,
      ltr: true,
      defaultValue: 'SAR',
    },
    {
      key: 'priceListType',
      label: p.priceListType,
      type: 'select',
      required: true,
      defaultValue: 'SALES',
      options: [
        { value: 'SALES', label: p.typeSalesList },
        { value: 'PURCHASE', label: p.typePurchaseList },
      ],
    },
    { key: 'isDefault', label: p.isDefault, type: 'checkbox' },
    { key: 'isActive', label: dict.common.active, type: 'checkbox', editOnly: true },
  ];
}

export function warehouseFields(locale: Locale, dict: ErpDictionary): ResourceField[] {
  return [
    {
      key: 'branchId',
      label: dict.fields.branch,
      type: 'select',
      required: true,
      createOnly: true,
      lookup: nameLookup(locale, '/org/branches'),
    },
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'isDefault', label: dict.pages.isDefault, type: 'checkbox' },
    { key: 'isActive', label: dict.common.active, type: 'checkbox', editOnly: true },
  ];
}

export function companyFields(dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'taxNumber', label: p.taxNumber, type: 'text', ltr: true },
    { key: 'commercialRegNo', label: p.commercialRegNo, type: 'text', ltr: true },
    {
      key: 'baseCurrencyCode',
      label: p.baseCurrency,
      type: 'text',
      required: true,
      ltr: true,
      defaultValue: 'SAR',
    },
    { key: 'phone', label: p.phone, type: 'text', ltr: true },
    { key: 'email', label: p.email, type: 'email', ltr: true },
    { key: 'addressEn', label: p.addressEn, type: 'textarea' },
    { key: 'addressAr', label: p.addressAr, type: 'textarea' },
    { key: 'allowNegativeStock', label: p.allowNegativeStock, type: 'checkbox' },
  ];
}

export function branchFields(dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'phone', label: p.phone, type: 'text', ltr: true },
    { key: 'addressEn', label: p.addressEn, type: 'textarea' },
    { key: 'addressAr', label: p.addressAr, type: 'textarea' },
    { key: 'isHeadquarters', label: p.headquarters, type: 'checkbox' },
  ];
}

export function fiscalYearFields(dict: ErpDictionary): ResourceField[] {
  const p = dict.pages;
  return [
    { key: 'code', label: dict.fields.code, type: 'text', required: true, ltr: true },
    { key: 'nameEn', label: dict.fields.nameEn, type: 'text', required: true },
    { key: 'nameAr', label: dict.fields.nameAr, type: 'text', required: true },
    { key: 'startDate', label: p.startDate, type: 'date', required: true },
    { key: 'endDate', label: p.endDate, type: 'date', required: true },
    {
      key: 'autoGenerateMonthlyPeriods',
      label: p.generatePeriods,
      type: 'checkbox',
      defaultValue: true,
    },
  ];
}
