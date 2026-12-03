import { describe, expect, it } from 'vitest';
import {
  REQUIRE_FULL_APP,
  hasWebApp,
  loadSharedModule,
} from '../helpers/env.js';
import { FIXTURE_QR_CASES } from '../helpers/fixtures.js';
import {
  inspectRtlLogicalTailwind,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import {
  FLOAT_MONETARY_MATH_REGEX,
  findPhysicalTailwindInFiles,
  stripTsComments,
} from './domain-rtl-scanner.js';

const REQUIRED_UI_KIT = [
  'ErpShell',
  'ErpDataTable',
  'DocumentPageShell',
  'EditableLinesGrid',
  'CustomFieldsSection',
  'AuditTimelineDrawer',
  'InvoicePrintTemplate',
] as const;

function resolveUiKitFiles(): Map<string, string> {
  const files = listFilesRel('apps/web/src/components', {
    extensions: ['.ts', '.tsx'],
  });
  const map = new Map<string, string>();
  for (const name of REQUIRED_UI_KIT) {
    const match = files.find(
      (f) =>
        f.endsWith(`/${name}.tsx`) ||
        f.endsWith(`/${name}.ts`) ||
        f.toLowerCase().includes(name.toLowerCase()),
    );
    if (!match) {
      throw new Error(`Missing required UI Kit component: ${name}`);
    }
    map.set(name, match);
  }
  return map;
}

describe('Tier 2 (F24): apps/web UI Kit RTL, Float Safety, Lifecycle & i18n Parity — Boundary Cases', () => {
  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'verifies all 7 UI Kit components exist and contain zero physical directional Tailwind classes',
    () => {
      expect(hasWebApp()).toBe(true);
      const kitMap = resolveUiKitFiles();
      expect(kitMap.size).toBe(7);

      const report = inspectRtlLogicalTailwind();
      const componentViolations = report.physicalViolations.filter((v) =>
        v.file.startsWith('apps/web/src/components/'),
      );
      expect(componentViolations).toEqual([]);

      const extraViolations = findPhysicalTailwindInFiles([...kitMap.values()]);
      expect(
        extraViolations,
        `Physical Tailwind violations in UI Kit:\n${extraViolations
          .map((v) => `${v.file}:${v.line} -> ${v.className}`)
          .join('\n')}`,
      ).toEqual([]);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'forbids external QR image APIs, Google fonts, and analytics scripts across all 7 UI Kit components',
    () => {
      expect(hasWebApp()).toBe(true);
      const kitMap = resolveUiKitFiles();
      for (const relPath of kitMap.values()) {
        const src = readTextRel(relPath);
        expect(src).not.toMatch(
          /chart\.googleapis\.com|api\.qrserver\.com|quickchart\.io|fonts\.(googleapis|gstatic)\.com|next\/font\/google/i,
        );
        expect(src).not.toMatch(/googletagmanager|google-analytics|posthog|mixpanel/i);
      }
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'ensures EditableLinesGrid delegates money math to @erp/shared/money without raw float multiplication',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = resolveUiKitFiles().get('EditableLinesGrid');
      if (!file) {
        throw new Error('EditableLinesGrid missing');
      }
      const src = readTextRel(file);
      const stripped = stripTsComments(file, src);
      expect(stripped).not.toMatch(/@erp\/database/);
      expect(stripped).not.toMatch(FLOAT_MONETARY_MATH_REGEX);
      expect(stripped).toMatch(/@erp\/shared/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'verifies CustomFieldsSection normalizes fieldType casing and guards optional options/customData',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = resolveUiKitFiles().get('CustomFieldsSection');
      if (!file) {
        throw new Error('CustomFieldsSection missing');
      }
      const src = readTextRel(file);
      expect(src).toMatch(/toUpperCase\s*\(|toLowerCase\s*\(|['"]SELECT['"]/);
      expect(src).toMatch(/options/);
      expect(src).toMatch(
        /rawValue\s*===\s*undefined|typeof\s+rawValue|customData\?\.\[|\?\?\s*\{\}|\?\?\s*''/,
      );
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'verifies DocumentPageShell guards lifecycle actions against terminal POSTED/REVERSED states',
    () => {
      expect(hasWebApp()).toBe(true);
      const file = resolveUiKitFiles().get('DocumentPageShell');
      if (!file) {
        throw new Error('DocumentPageShell missing');
      }
      const src = readTextRel(file);
      expect(src).toMatch(/canTransition|resolveActionTargetStatus|ALLOWED_STATUS_TRANSITIONS/);
      expect(src).toMatch(/REVERSED/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'verifies InvoicePrintTemplate guards optional fields and @erp/shared/einvoice-qr preserves Arabic UTF-8 TLV bytes',
    async () => {
      expect(hasWebApp()).toBe(true);
      const file = resolveUiKitFiles().get('InvoicePrintTemplate');
      if (!file) {
        throw new Error('InvoicePrintTemplate missing');
      }
      const src = readTextRel(file);
      expect(src).toMatch(/encodeZatcaTlvQr/);
      expect(src).toMatch(/lines/);

      const qr = await loadSharedModule<{
        encodeZatcaTlvQr: (input: {
          sellerName: string;
          vatNumber: string;
          timestampIso: string;
          totalWithVat: string;
          vatTotal: string;
        }) => string;
        decodeZatcaTlvQr: (b64: string) => Record<number, string>;
      }>('einvoice-qr');
      const encoded = qr.encodeZatcaTlvQr({
        sellerName: FIXTURE_QR_CASES.arabicInvoice.sellerName,
        vatNumber: FIXTURE_QR_CASES.arabicInvoice.vatNumber,
        timestampIso: FIXTURE_QR_CASES.arabicInvoice.timestamp,
        totalWithVat: FIXTURE_QR_CASES.arabicInvoice.invoiceTotal,
        vatTotal: FIXTURE_QR_CASES.arabicInvoice.vatTotal,
      });
      const decoded = qr.decodeZatcaTlvQr(encoded);
      expect(decoded[1]).toBe(FIXTURE_QR_CASES.arabicInvoice.sellerName);
      expect(decoded[4]).toBe(FIXTURE_QR_CASES.arabicInvoice.invoiceTotal);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'verifies complete EN/AR @erp/shared/i18n dictionary key parity and non-empty UI Kit labels',
    async () => {
      expect(hasWebApp()).toBe(true);
      const i18n = await loadSharedModule<{
        en: Record<string, Record<string, string>>;
        ar: Record<string, Record<string, string>>;
      }>('i18n');

      for (const section of ['nav', 'statuses', 'actions', 'fields', 'validation', 'print']) {
        const enSec = i18n.en[section];
        const arSec = i18n.ar[section];
        expect(enSec, `Missing EN section ${section}`).toBeDefined();
        expect(arSec, `Missing AR section ${section}`).toBeDefined();
        if (!enSec || !arSec) {
          throw new Error(`Missing i18n section ${section}`);
        }
        expect(Object.keys(arSec).sort()).toEqual(Object.keys(enSec).sort());
        for (const [k, v] of Object.entries(arSec)) {
          expect(v.trim().length, `Empty AR translation for ${section}.${k}`).toBeGreaterThan(0);
        }
      }
    },
  );
});
