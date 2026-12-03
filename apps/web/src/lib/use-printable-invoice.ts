'use client';

import { useMemo } from 'react';
import type { PrintableInvoiceData } from '@/components/print/InvoicePrintTemplate';
import type { CommercialDocumentRecord } from './documents';
import { buildPrintableInvoice, type PrintCompany, type PrintPartner } from './print-mapper';
import { useApiQuery } from './use-api-query';
import { useSession } from './use-locale';
import { LOOKUP_LIMIT, useLookupRows, type ItemRow, type NamedRow } from './use-lookups';

interface CompanyRecord extends PrintCompany {
  id: string;
}

export interface PrintableInvoiceState {
  invoice: PrintableInvoiceData | null;
  status: CommercialDocumentRecord['status'] | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

/** Loads a sales document with seller/buyer/item lookups and maps it for InvoicePrintTemplate. */
export function usePrintableInvoice(id: string, fallbackError: string): PrintableInvoiceState {
  const session = useSession();
  const doc = useApiQuery<CommercialDocumentRecord>(`/sales/documents/${id}`, { fallbackError });
  const partner = useApiQuery<PrintPartner>(doc.data ? `/master-data/partners/${doc.data.partnerId}` : null, {
    fallbackError,
  });
  const companies = useApiQuery<CompanyRecord[]>('/org/companies');
  const items = useLookupRows<ItemRow>(`/master-data/items?${LOOKUP_LIMIT}`);
  const uoms = useLookupRows<NamedRow & { code: string }>('/master-data/uoms');

  const invoice = useMemo(() => {
    if (!doc.data) {
      return null;
    }
    const company =
      (companies.data ?? []).find((c) => c.id === session?.companyId) ?? companies.data?.[0] ?? null;
    return buildPrintableInvoice({
      doc: doc.data,
      company,
      partner: partner.data,
      items: items.rows,
      uoms: uoms.rows.map((u) => ({ id: u.id, code: u.code })),
    });
  }, [doc.data, companies.data, partner.data, items.rows, uoms.rows, session?.companyId]);

  return {
    invoice,
    status: doc.data?.status ?? null,
    loading: doc.loading && !doc.data,
    error: doc.error ?? partner.error,
    refetch: () => {
      doc.refetch();
      partner.refetch();
    },
  };
}
