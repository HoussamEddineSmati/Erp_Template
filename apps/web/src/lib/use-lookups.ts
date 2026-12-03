'use client';

import { useMemo } from 'react';
import type {
  EditableLineItemOption,
  EditableLineTaxOption,
  EditableLineUomOption,
} from '@/components/erp/EditableLinesGrid';
import { extractItems } from './resource-form';
import { useApiQuery } from './use-api-query';

export interface NamedRow {
  id: string;
  code?: string;
  sku?: string;
  nameEn: string;
  nameAr: string;
}

export interface ItemRow extends NamedRow {
  sku: string;
  baseUomId: string;
  salePrice: string;
  standardCost: string;
  defaultTaxId: string | null;
  itemType?: string;
}

export interface TaxRow extends NamedRow {
  rate: string;
}

export interface PartnerLookupRow extends NamedRow {
  partnerType: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  taxNumber?: string | null;
  commercialRegNo?: string | null;
  addressEn?: string | null;
  addressAr?: string | null;
  phone?: string | null;
}

export const LOOKUP_LIMIT = 'pageSize=200';

/** Generic list lookup (array or paged `{items}`), tolerant of 403/404 (returns []). */
export function useLookupRows<T>(path: string | null): { rows: T[]; loading: boolean } {
  const query = useApiQuery<unknown>(path);
  const rows = useMemo(() => extractItems<T>(query.data), [query.data]);
  return { rows, loading: query.loading };
}

export interface DocumentLookups {
  partners: PartnerLookupRow[];
  items: EditableLineItemOption[];
  uoms: EditableLineUomOption[];
  taxRates: EditableLineTaxOption[];
  warehouses: NamedRow[];
  loading: boolean;
}

/** Everything the commercial document editor needs, mapped to grid option shapes. */
export function useDocumentLookups(domain: 'sales' | 'purchasing'): DocumentLookups {
  const partners = useLookupRows<PartnerLookupRow>(`/master-data/partners?${LOOKUP_LIMIT}`);
  const items = useLookupRows<ItemRow>(`/master-data/items?${LOOKUP_LIMIT}`);
  const uoms = useLookupRows<NamedRow & { code: string }>('/master-data/uoms');
  const taxes = useLookupRows<TaxRow>('/accounting/tax-rates');
  const warehouses = useLookupRows<NamedRow>('/inventory/warehouses');

  const itemOptions = useMemo<EditableLineItemOption[]>(
    () =>
      items.rows.map((row) => ({
        id: row.id,
        sku: row.sku,
        nameEn: row.nameEn,
        nameAr: row.nameAr,
        defaultUomId: row.baseUomId,
        defaultPrice: domain === 'purchasing' ? row.standardCost : row.salePrice,
        defaultTaxId: row.defaultTaxId,
      })),
    [items.rows, domain],
  );
  const uomOptions = useMemo<EditableLineUomOption[]>(
    () =>
      uoms.rows.map((row) => ({
        id: row.id,
        code: row.code,
        nameEn: row.nameEn,
        nameAr: row.nameAr,
      })),
    [uoms.rows],
  );
  const taxOptions = useMemo<EditableLineTaxOption[]>(
    () =>
      taxes.rows.map((row) => ({
        id: row.id,
        code: row.code ?? '',
        nameEn: row.nameEn,
        nameAr: row.nameAr,
        ratePercent: row.rate,
      })),
    [taxes.rows],
  );

  return {
    partners: partners.rows,
    items: itemOptions,
    uoms: uomOptions,
    taxRates: taxOptions,
    warehouses: warehouses.rows,
    loading: partners.loading || items.loading || uoms.loading || taxes.loading || warehouses.loading,
  };
}
