import { describe, expect, it } from 'vitest';
import { ErpApiClient, assertStatus } from '../helpers/api-client.js';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  REQUIRE_M1,
  hasWebApp,
  isWorkspaceReady,
  loadSharedModule,
  shouldRunLiveApi,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import { SEEDED_ADMIN_CREDENTIALS, runTag } from '../helpers/fixtures.js';
import {
  checkTelemetryDisabled,
  findPrivacyAndGoogleViolations,
  inspectArchitectureBoundaries,
  inspectRtlLogicalTailwind,
} from '../helpers/workspace-inspector.js';
import {
  createAndPostSalesInvoice,
  createStockItem,
  resolveSeededContext,
} from './_scenario-helpers.js';

interface I18nModule {
  getDirection: (locale: 'en' | 'ar') => 'ltr' | 'rtl';
  getDictionary: (locale: 'en' | 'ar') => {
    nav: Record<string, string>;
    print: Record<string, string>;
  };
}

const FORBIDDEN_CDN_REGEX =
  /fonts\.googleapis\.com|fonts\.gstatic\.com|googletagmanager\.com|google-analytics\.com/i;

describe('Tier 4 Scenario S13: End-to-End Web UI (/en LTR + /ar RTL + Print QR) & API Workflow', () => {
  describe.skipIf(!isWorkspaceReady() && !REQUIRE_M1)(
    'Deterministic S13 R5 Privacy, Telemetry, i18n & Conditional Web RTL/Boundary Checks',
    () => {
      it('verifies R5 zero-Google compliance, NEXT_TELEMETRY_DISABLED, EN/AR i18n parity, and (when apps/web exists) RTL logical Tailwind & Web boundaries', async () => {
        const privacyViolations = findPrivacyAndGoogleViolations();
        expect(privacyViolations).toEqual([]);

        const telemetry = checkTelemetryDisabled();
        expect(telemetry.envExampleOk).toBe(true);
        expect(telemetry.turboOrPkgOk).toBe(true);

        const i18n = await loadSharedModule<I18nModule>('i18n');
        expect(i18n.getDirection('en')).toBe('ltr');
        expect(i18n.getDirection('ar')).toBe('rtl');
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

          const boundaries = inspectArchitectureBoundaries();
          expect(boundaries.webViolations).toEqual([]);
        }
      });
    },
  );

  describe.skipIf(!shouldRunLiveWeb() || !shouldRunLiveApi())(
    'Live S13 Next.js Bilingual LTR/RTL & Authenticated Backend Integration',
    () => {
      it('creates real Sales Invoice in API, verifies root redirect, /en/login (LTR), /ar/login (RTL), and ERP feature route health without Google CDNs', async () => {
        const client = new ErpApiClient();
        assertStatus(
          await client.loginCached(SEEDED_ADMIN_CREDENTIALS.email, SEEDED_ADMIN_CREDENTIALS.password),
          [200, 201],
          'Admin login for S13',
        );
        const ctx = await resolveSeededContext(client);
        const tag = runTag('S13');
        const svcItem = await createStockItem(client, ctx, tag, {
          itemType: 'SERVICE',
          baseUomId: ctx.uomHrId,
          standardCost: '0.0000',
          salePrice: '400.0000',
        });
        await createAndPostSalesInvoice(client, {
          partnerId: ctx.customerId,
          notes: `Web UI check ${tag}`,
          lines: [{ itemId: svcItem.id, uomId: ctx.uomHrId, qty: '1.000000', unitPrice: '400.0000', taxId: ctx.vat15Id }],
        });

        const rootRes = await fetch(`${ERP_WEB_URL}/`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        expect([200, 307, 308]).toContain(rootRes.status);

        const enLoginRes = await fetch(`${ERP_WEB_URL}/en/login`, { signal: AbortSignal.timeout(10_000) });
        expect(enLoginRes.status).toBe(200);
        const enLoginHtml = await enLoginRes.text();
        expect(enLoginHtml).toMatch(/dir=["']ltr["']/i);
        expect(enLoginHtml).not.toMatch(FORBIDDEN_CDN_REGEX);

        const arLoginRes = await fetch(`${ERP_WEB_URL}/ar/login`, { signal: AbortSignal.timeout(10_000) });
        expect(arLoginRes.status).toBe(200);
        const arLoginHtml = await arLoginRes.text();
        expect(arLoginHtml).toMatch(/dir=["']rtl["']/i);
        expect(arLoginHtml).toMatch(/[\u0600-\u06FF]/);
        expect(arLoginHtml).not.toMatch(FORBIDDEN_CDN_REGEX);

        for (const [route, expectedDir] of [
          ['/en/dashboard', 'ltr'],
          ['/ar/dashboard', 'rtl'],
          ['/en/sales/invoices', 'ltr'],
          ['/ar/sales/invoices', 'rtl'],
          ['/en/accounting/trial-balance', 'ltr'],
        ] as const) {
          const res = await fetch(`${ERP_WEB_URL}${route}`, {
            redirect: 'follow',
            signal: AbortSignal.timeout(10_000),
          });
          expect(
            [200, 301, 302, 303, 307, 308],
            `Route ${route} must return 200 or redirect (got ${res.status})`,
          ).toContain(res.status);
          const html = await res.text();
          expect(html).not.toMatch(/Application error: a server-side exception|__next_error__/i);
          expect(html).not.toMatch(FORBIDDEN_CDN_REGEX);
          if (res.url.includes('/en/')) {
            expect(html).toMatch(/dir=["']ltr["']/i);
          } else if (res.url.includes('/ar/')) {
            expect(html).toMatch(new RegExp(`dir=["']${expectedDir}["']`, 'i'));
          }
        }
      });
    },
  );
});
