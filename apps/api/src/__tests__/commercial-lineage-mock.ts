import { toDecimal } from '@erp/shared';

type Row = Record<string, unknown>;

/**
 * In-memory evaluation of the raw SQL issued by
 * `modules/domains/commercial-integrity/commercial-integrity.ts` so the
 * sales/purchasing unit-test harnesses can exercise lineage rules without a DB.
 *
 * Returns `null` when `text` is not a lineage query.
 */
export function handleLineageQuery(
  family: 'sales' | 'purchase',
  text: string,
  params: unknown[],
  docs: Row[],
  lines: Row[],
): { rows: Row[] } | null {
  const docsTable = family === 'sales' ? 'sales_documents' : 'purchase_documents';
  const linesTable =
    family === 'sales' ? 'sales_document_lines' : 'purchase_document_lines';
  const hasLines = text.includes(linesTable);
  const hasDocs = text.includes(docsTable);
  if (!hasLines && !hasDocs) return null;
  if (text.includes('FOR UPDATE')) return null;
  if (!text.includes('l.item_id') && !text.includes('d.doc_number')) return null;

  const sumByItem = (docIds: Set<string>) => {
    const acc = new Map<string, ReturnType<typeof toDecimal>>();
    for (const l of lines) {
      if (!docIds.has(String(l.documentId))) continue;
      const itemId = String(l.itemId);
      acc.set(
        itemId,
        (acc.get(itemId) ?? toDecimal(0)).plus(toDecimal(String(l.baseQty))),
      );
    }
    return {
      rows: [...acc.entries()].map(([item_id, qty]) => ({
        item_id,
        qty: qty.toFixed(6),
      })),
    };
  };

  // Σ base_qty per item on one document
  if (text.includes('GROUP BY') && !text.includes('JOIN')) {
    const [documentId] = params as [string];
    return sumByItem(new Set([documentId]));
  }

  // children filter: params = [companyId, excludeId, sourceId, (via: companyId, sourceId, viaType)?, docType?]
  const p = [...params];
  const companyId = String(p.shift());
  const excludeId = String(p.shift());
  const sourceId = String(p.shift());
  let viaDocType: string | null = null;
  if (text.includes('IN (')) {
    p.shift();
    p.shift();
    viaDocType = String(p.shift());
  }
  const docType = text.includes('d.doc_type =') ? String(p.shift()) : null;
  const warehouseOnly = text.includes('d.warehouse_id IS NOT NULL');

  const viaIds = new Set(
    viaDocType
      ? docs
          .filter(
            (d) =>
              d.companyId === companyId &&
              d.sourceDocumentId === sourceId &&
              d.docType === viaDocType &&
              d.status === 'POSTED',
          )
          .map((d) => String(d.id))
      : [],
  );

  const children = docs.filter(
    (d) =>
      d.companyId === companyId &&
      d.status === 'POSTED' &&
      d.id !== excludeId &&
      (d.sourceDocumentId === sourceId ||
        (typeof d.sourceDocumentId === 'string' &&
          viaIds.has(d.sourceDocumentId))) &&
      (!docType || d.docType === docType) &&
      (!warehouseOnly || Boolean(d.warehouseId)),
  );

  if (text.includes('GROUP BY')) {
    return sumByItem(new Set(children.map((c) => String(c.id))));
  }

  return {
    rows: children.slice(0, 20).map((c) => ({
      id: c.id,
      doc_type: c.docType,
      doc_number: c.docNumber,
    })),
  };
}
