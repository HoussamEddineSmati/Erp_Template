import { describe, expect, it } from 'vitest';
import { REQUIRE_FULL_APP, hasWebApp } from '../helpers/env.js';
import { listFilesRel, readTextRel } from '../helpers/workspace-inspector.js';

function findComponentFile(componentName: string): string {
  const candidates = listFilesRel('apps/web/src/components', {
    extensions: ['.ts', '.tsx'],
  });
  const match = candidates.find(
    (p) =>
      p.endsWith(`/${componentName}.tsx`) ||
      p.endsWith(`/${componentName}.ts`) ||
      p.toLowerCase().includes(componentName.toLowerCase()),
  );
  if (!match) {
    throw new Error(`UI Kit component ${componentName} not found under apps/web/src/components`);
  }
  return match;
}

describe('Tier 1 (F24): apps/web Reusable ERP UI Kit Components — Happy Path', () => {
  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements ErpShell with bilingual nav labels, RBAC permission filtering, branch switcher, and EN/AR toggle',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('ErpShell');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+ErpShell\b/);
      expect(src).toMatch(/hasPermission|permissions/);
      expect(src).toMatch(/branch/i);
      expect(src).toMatch(/en|ar/);
      expect(src).toMatch(/\b(?:ms|me|ps|pe|text-start|text-end)-?/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements ErpDataTable with typed columns, search/filter, loading/empty states, and logical text alignment',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('ErpDataTable');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+ErpDataTable\b/);
      expect(src).toMatch(/columns/);
      expect(src).toMatch(/search|filter/i);
      expect(src).toMatch(/loading|noData|empty/i);
      expect(src).toMatch(/text-start|text-end/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements DocumentPageShell integrating @erp/shared/document-lifecycle actions, print, and audit triggers',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('DocumentPageShell');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+DocumentPageShell\b/);
      expect(src).toMatch(/document-lifecycle|DocumentStatus|canTransition/);
      expect(src).toMatch(/submit|approve|reject|post|reverse/i);
      expect(src).toMatch(/print/i);
      expect(src).toMatch(/audit/i);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements EditableLinesGrid using @erp/shared/money for line subtotal, discount, VAT, and document totals',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('EditableLinesGrid');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+EditableLinesGrid\b/);
      expect(src).toMatch(/@erp\/shared(?:\/money)?/);
      expect(src).toMatch(/calculateLineAmounts|calculateDocumentTotals|roundMoney/);
      expect(src).toMatch(/discount/i);
      expect(src).toMatch(/tax/i);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements CustomFieldsSection supporting all 6 field types, customData binding, and bilingual labels',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('CustomFieldsSection');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+CustomFieldsSection\b/);
      for (const fieldType of ['TEXT', 'NUMBER', 'DECIMAL', 'DATE', 'BOOLEAN', 'SELECT']) {
        expect(src.toUpperCase()).toContain(fieldType);
      }
      expect(src).toMatch(/labelEn|labelAr/);
      expect(src).toMatch(/customData|custom_data|Record<string,\s*unknown>/);
      expect(src).toMatch(/fieldKey/);
      expect(src).toMatch(/onChange/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements AuditTimelineDrawer with RTL-safe slide-over positioning and actor/timestamp/diff rendering',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('AuditTimelineDrawer');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+AuditTimelineDrawer\b/);
      expect(src).toMatch(/end-0|start-0|inset-inline/);
      expect(src).toMatch(/beforeData|afterData|before_data|after_data|diff/i);
      expect(src).toMatch(/actor|createdAt|timestamp/i);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements InvoicePrintTemplate with bilingual LTR/RTL, print CSS, @erp/shared/einvoice-qr, and local qrcode',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = findComponentFile('InvoicePrintTemplate');
      const src = readTextRel(file);
      expect(src).toMatch(/export\s+(?:function|const)\s+InvoicePrintTemplate\b/);
      expect(src).toMatch(/getDirection|dir=\{dir\}|ltr|rtl/);
      expect(src).toMatch(/print:|@media\s+print/);
      expect(src).toMatch(/encodeZatcaTlvQr|einvoice-qr/);
      expect(src).toMatch(/from\s+['"]qrcode['"]/);
    },
  );
});
