import { describe, expect, it } from 'vitest';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  hasWebApp,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import { existsRel, listFilesRel, readTextRel } from '../helpers/workspace-inspector.js';

function hasWebFeaturePages(): boolean {
  if (!hasWebApp()) {
    return false;
  }
  if (existsRel('apps/web/src/app/[locale]/login/page.tsx')) {
    return true;
  }
  const localeFiles = listFilesRel('apps/web/src/app/[locale]', {
    extensions: ['.tsx', '.ts'],
  });
  return localeFiles.some(
    (f) =>
      f.endsWith('page.tsx') &&
      /\/(?:\(erp\)|dashboard|sales|accounting|inventory|purchasing|treasury|master-data|org|platform|admin)\b/.test(
        f,
      ),
  );
}

function getLocalePageFiles(): string[] {
  return listFilesRel('apps/web/src/app/[locale]', {
    extensions: ['.tsx', '.ts'],
  }).filter((f) => f.endsWith('page.tsx'));
}

describe('Tier 1 (F25): apps/web ERP Feature Pages (Login, Dashboard, Domains & Admin) — Happy Path', () => {
  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'provides localized Login page with email/password inputs and auth login helper',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const loginPage = 'apps/web/src/app/[locale]/login/page.tsx';
      expect(existsRel(loginPage)).toBe(true);
      const src = readTextRel(loginPage);
      expect(src).toMatch(/email/i);
      expect(src).toMatch(/password/i);
      expect(src).toMatch(/login/i);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'implements Dashboard, Organization, and Platform Admin pages composing ErpShell/ErpDataTable',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const pages = getLocalePageFiles();
      expect(pages.some((p) => /dashboard/.test(p))).toBe(true);
      expect(pages.some((p) => /org|companies|branches|fiscal/.test(p))).toBe(true);
      expect(pages.some((p) => /platform|admin|users|workflows|audit/.test(p))).toBe(true);

      const combined = pages.map((p) => readTextRel(p)).join('\n');
      expect(combined).toMatch(/ErpShell|ErpDataTable/);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'implements Master Data (Partners, Items, UoMs, Price Lists) and Inventory (Warehouses, Balances, Ledger) pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const pages = getLocalePageFiles();
      expect(pages.some((p) => /master-data|partners|items/.test(p))).toBe(true);
      expect(pages.some((p) => /inventory|warehouses|stock/.test(p))).toBe(true);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'implements Sales (O2C + InvoicePrintTemplate QR) and Purchasing (P2P) pages with DocumentPageShell/EditableLinesGrid',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const pages = getLocalePageFiles();
      const salesPages = pages.filter((p) => /sales|invoices|quotations|orders/.test(p));
      const purchasingPages = pages.filter((p) => /purchasing|bills|receipts/.test(p));
      expect(salesPages.length).toBeGreaterThan(0);
      expect(purchasingPages.length).toBeGreaterThan(0);

      const salesAndPurchSrc = [...salesPages, ...purchasingPages]
        .map((p) => readTextRel(p))
        .join('\n');
      expect(salesAndPurchSrc).toMatch(/DocumentPageShell|EditableLinesGrid/);
      expect(salesAndPurchSrc).toMatch(/InvoicePrintTemplate/);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'implements Treasury (Bank/Cash, Payments) and Accounting (CoA, Journals, Trial Balance, GL) pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const pages = getLocalePageFiles();
      expect(pages.some((p) => /treasury|payments|bank/.test(p))).toBe(true);
      expect(pages.some((p) => /accounting|accounts|journals|trial-balance/.test(p))).toBe(true);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'serves /en/login and /ar/login with HTTP 200, password input, dir="ltr"/"rtl", and Arabic UTF-8 labels',
    async () => {
      const enRes = await fetch(`${ERP_WEB_URL}/en/login`, {
        signal: AbortSignal.timeout(5000),
      });
      expect(enRes.status).toBe(200);
      const enHtml = await enRes.text();
      expect(enHtml).toMatch(/dir=["']ltr["']/i);
      expect(enHtml).toMatch(/type=["']password["']/i);

      const arRes = await fetch(`${ERP_WEB_URL}/ar/login`, {
        signal: AbortSignal.timeout(5000),
      });
      expect(arRes.status).toBe(200);
      const arHtml = await arRes.text();
      expect(arHtml).toMatch(/dir=["']rtl["']/i);
      expect(arHtml).toMatch(/[\u0600-\u06FF]/);
      expect(arHtml).toMatch(/type=["']password["']/i);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'serves primary ERP feature routes cleanly (HTTP 200 or 3xx login redirect, zero 404/500)',
    async () => {
      const routes = [
        '/en/dashboard',
        '/en/sales/invoices',
        '/en/accounting/trial-balance',
        '/ar/dashboard',
      ];
      for (const route of routes) {
        const res = await fetch(`${ERP_WEB_URL}${route}`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        expect(
          res.status === 200 || (res.status >= 300 && res.status < 400),
          `Route ${route} returned unexpected status ${res.status}`,
        ).toBe(true);
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location') ?? '';
          expect(loc).toMatch(/login/);
        }
      }
    },
  );
});
