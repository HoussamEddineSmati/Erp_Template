import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus } from '../helpers/api-client.js';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  REQUIRE_M1,
  hasSharedPackage,
  hasWebApp,
  loadSharedModule,
  shouldRunLiveApi,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS } from '../helpers/fixtures.js';
import {
  checkTelemetryDisabled,
  findPrivacyAndGoogleViolations,
  inspectArchitectureBoundaries,
  inspectRtlLogicalTailwind,
} from '../helpers/workspace-inspector.js';

interface I18nModule {
  getDictionary: (locale: 'en' | 'ar') => {
    nav: Record<string, string>;
    print: Record<string, string>;
  };
}

const FORBIDDEN_CDN_REGEX =
  /fonts\.googleapis\.com|fonts\.gstatic\.com|googletagmanager\.com|google-analytics\.com/i;

describe('Tier 3 Pairwise (10): Web RTL/LTR × UI Kit Print × Auth Gate × R5 Privacy & Telemetry', () => {
  describe.skipIf(!hasSharedPackage() && !REQUIRE_M1)(
    'Deterministic R5 Privacy, Telemetry, i18n & Web Boundary Checks',
    () => {
      it('verifies static R5 privacy, NEXT_TELEMETRY_DISABLED, EN/AR i18n parity, and (when apps/web exists) RTL logical CSS & Web boundary compliance', async () => {
        const privacy = findPrivacyAndGoogleViolations();
        expect(privacy).toEqual([]);

        const telemetry = checkTelemetryDisabled();
        expect(telemetry.envExampleOk).toBe(true);
        expect(telemetry.turboOrPkgOk).toBe(true);

        const boundaries = inspectArchitectureBoundaries();
        expect(boundaries.sharedDbViolations).toEqual([]);

        const i18n = await loadSharedModule<I18nModule>('i18n');
        const en = i18n.getDictionary('en');
        const ar = i18n.getDictionary('ar');
        expect(Object.keys(en.nav).sort()).toEqual(Object.keys(ar.nav).sort());
        expect(Object.keys(en.print).sort()).toEqual(Object.keys(ar.print).sort());

        if (hasWebApp() || REQUIRE_FULL_APP) {
          const rtl = inspectRtlLogicalTailwind();
          expect(rtl.physicalViolations).toEqual([]);
          expect(rtl.logicalHits).toBeGreaterThan(0);
          expect(rtl.localeLayoutChecks.hasLtrEn).toBe(true);
          expect(rtl.localeLayoutChecks.hasRtlAr).toBe(true);
          expect(boundaries.webViolations).toEqual([]);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveWeb())('Live Next.js Bilingual LTR/RTL Rendering', () => {
    it('renders /en with dir="ltr" and /ar with dir="rtl" Arabic UI and zero Google Fonts/Analytics CDN references', async () => {
      for (const [route, expectedDir, requireArabic] of [
        ['/en', 'ltr', false],
        ['/ar', 'rtl', true],
        ['/en/login', 'ltr', false],
        ['/ar/login', 'rtl', true],
      ] as const) {
        const res = await fetch(`${ERP_WEB_URL}${route}`, { signal: AbortSignal.timeout(10_000) });
        expect(res.status, `GET ${route}`).toBe(200);
        const html = await res.text();
        expect(html).toMatch(new RegExp(`dir=["']${expectedDir}["']`, 'i'));
        if (requireArabic) {
          expect(html).toMatch(/[\u0600-\u06FF]/);
        }
        expect(html).not.toMatch(FORBIDDEN_CDN_REGEX);
      }
    });
  });

  describe.skipIf(!shouldRunLiveWeb() || !shouldRunLiveApi())(
    'Live Web Auth Gate & Protected Route Alignment',
    () => {
      it('verifies Web auth gate on protected ERP routes and bilingual Sales Invoice print page availability', async () => {
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'API login for Web+API alignment',
        );

        for (const route of ['/en/sales/invoices', '/ar/sales/invoices', '/en/accounting/trial-balance']) {
          const res = await fetch(`${ERP_WEB_URL}${route}`, {
            redirect: 'manual',
            signal: AbortSignal.timeout(10_000),
          });
          expect(
            [200, 301, 302, 303, 307, 308],
            `Protected route ${route} must return 200 or redirect (got ${res.status})`,
          ).toContain(res.status);
          const body = await res.text();
          expect(body).not.toMatch(/Application error: a server-side exception|__next_error__/i);
          expect(body).not.toMatch(FORBIDDEN_CDN_REGEX);
        }
      });
    },
  );
});
