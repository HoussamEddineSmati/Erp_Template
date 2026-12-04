export {
  ErpLocaleProvider,
  useErpLocale,
  type ErpLocaleContextValue,
  type ErpLocaleProviderProps,
} from './erp/ErpContext';

export {
  ErpShell,
  type ErpBranchOption,
  type ErpNavGroup,
  type ErpNavItem,
  type ErpShellProps,
} from './erp/ErpShell';

export {
  ErpDataTable,
  type ErpColumn,
  type ErpDataTableProps,
} from './erp/ErpDataTable';

export {
  DocumentPageShell,
  getAvailableDocumentActions,
  type DocumentPageShellProps,
} from './erp/DocumentPageShell';

export {
  EditableLinesGrid,
  computeGridTotals,
  createEmptyLine,
  recomputeLine,
  type EditableDocumentLine,
  type EditableLineItemOption,
  type EditableLineTaxOption,
  type EditableLineUomOption,
  type EditableLinesGridProps,
} from './erp/EditableLinesGrid';

export {
  CustomFieldsSection,
  finalizeCustomDecimalInput,
  isValidCustomDecimalString,
  normalizeCustomFieldType,
  sanitizeCustomDecimalInput,
  resolveCustomFieldOptions,
  type CustomFieldDefinitionItem,
  type CustomFieldsSectionProps,
  type CustomFieldType,
} from './erp/CustomFieldsSection';

export {
  AuditTimelineDrawer,
  computeAuditFieldDiffs,
  type AuditFieldDiff,
  type AuditLogEntryItem,
  type AuditTimelineDrawerProps,
} from './erp/AuditTimelineDrawer';

export {
  InvoicePrintTemplate,
  generateZatcaQrDataUrl,
  generateZatcaQrSvg,
  resolveInvoiceTlvPayload,
  type InvoicePrintTemplateProps,
  type PrintableInvoiceData,
  type PrintableInvoiceLine,
  type PrintablePartyInfo,
} from './print/InvoicePrintTemplate';
