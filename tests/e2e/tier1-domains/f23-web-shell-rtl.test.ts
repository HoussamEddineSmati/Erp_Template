import { describe, expect, it } from 'vitest';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  hasWebApp,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import {
  checkTelemetryDisabled,
  existsRel,
  inspectRtlLogicalTailwind,
  listFilesRel,
  readJsonRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';

interface WebPackageJson {
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

async function fetchFollowLocaleRedirect(
  path: string,
): Promise<{ status: number; html: string; finalUrl: string }> {
  const initialUrl = `${ERP_WEB_URL}${path}`;
  const res = await fetch(initialUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    if (!location) {
      throw new Error(`Redirect ${res.status} without Location header from ${initialUrl}`);
    }
    const targetUrl = location.startsWith('http')
      ? location
      : `${ERP_WEB_URL}${location.startsWith('/') ? location : `/${location}`}`;
    const followed = await fetch(targetUrl, {
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    return {
      status: followed.status,
      html: await followed.text(),
      finalUrl: followed.url,
    };
  }

  return {
    status: res.status,
    html: await res.text(),
    finalUrl: initialUrl,
  };
}

describe('Tier 1 (F23): apps/web Next.js 15 Shell, EN/AR RTL, Local Fonts & API Client — Happy Path', () => {
  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'configures apps/web/package.json dependencies and NEXT_TELEMETRY_DISABLED across Next.js config',
    () => {
      expect(hasWebApp()).toBe(true);
      const pkg = readJsonRel<WebPackageJson>('apps/web/package.json');
      expect(pkg.dependencies?.next).toBeDefined();
      expect(pkg.dependencies?.react).toBeDefined();
      expect(pkg.dependencies?.['react-dom']).toBeDefined();
      expect(pkg.dependencies?.['@erp/shared']).toBeDefined();

      const scriptsText = JSON.stringify(pkg.scripts ?? {});
      expect(scriptsText).toMatch(/NEXT_TELEMETRY_DISABLED/);

      const telemetry = checkTelemetryDisabled();
      expect(telemetry.nextConfigOk).toBe(true);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'defines Tailwind CSS, local/system font stacks, and @media print styling without Google Fonts',
    () => {
      expect(hasWebApp()).toBe(true);
      const globalsPath = existsRel('apps/web/src/app/globals.css')
        ? 'apps/web/src/app/globals.css'
        : listFilesRel('apps/web/src', { extensions: ['.css'] })[0];
      expect(globalsPath).toBeDefined();
      if (!globalsPath) {
        throw new Error('apps/web CSS stylesheet missing');
      }
      const globalsCss = readTextRel(globalsPath);
      expect(globalsCss).toMatch(/@tailwind\s+base|@import\s+["']tailwindcss/);
      expect(globalsCss).toMatch(/@media\s+print/);
      expect(globalsCss).not.toMatch(/fonts\.(googleapis|gstatic)\.com/i);

      const twConfig = [
        'apps/web/tailwind.config.ts',
        'apps/web/tailwind.config.mjs',
        'apps/web/tailwind.config.js',
      ].find((p) => existsRel(p));
      expect(twConfig).toBeDefined();
      if (twConfig) {
        const twText = readTextRel(twConfig);
        expect(twText).toMatch(/content/);
      }
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'implements locale middleware supporting en/ar, root redirect, and _next/static exclusions',
    () => {
      expect(hasWebApp()).toBe(true);
      const mwPath = ['apps/web/src/middleware.ts', 'apps/web/middleware.ts'].find((p) =>
        existsRel(p),
      );
      expect(mwPath).toBeDefined();
      if (!mwPath) {
        throw new Error('apps/web middleware.ts missing');
      }
      const mw = readTextRel(mwPath);
      expect(mw).toMatch(/['"]en['"]/);
      expect(mw).toMatch(/['"]ar['"]/);
      expect(mw).toMatch(/matcher/);
      expect(mw).toMatch(/_next/);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'configures [locale]/layout.tsx with dir="ltr" (en), dir="rtl" (ar), lang attribute, and @erp/shared/i18n',
    () => {
      expect(hasWebApp()).toBe(true);
      const layoutPath = 'apps/web/src/app/[locale]/layout.tsx';
      expect(existsRel(layoutPath)).toBe(true);
      const layout = readTextRel(layoutPath);
      expect(layout).toMatch(/lang\s*=/);
      expect(layout).toMatch(/getDictionary|@erp\/shared/);

      const rtlReport = inspectRtlLogicalTailwind();
      expect(rtlReport.localeLayoutChecks.layoutFound).toBe(true);
      expect(rtlReport.localeLayoutChecks.hasLtrEn).toBe(true);
      expect(rtlReport.localeLayoutChecks.hasRtlAr).toBe(true);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'provides lib/{api-client,auth,i18n}.ts with JWT/scope/Accept-Language headers and token refresh',
    () => {
      expect(hasWebApp()).toBe(true);
      expect(existsRel('apps/web/src/lib/api-client.ts')).toBe(true);
      expect(existsRel('apps/web/src/lib/auth.ts')).toBe(true);
      expect(existsRel('apps/web/src/lib/i18n.ts')).toBe(true);

      const apiClient = readTextRel('apps/web/src/lib/api-client.ts');
      expect(apiClient).toMatch(/NEXT_PUBLIC_API_URL/);
      expect(apiClient).toMatch(/Authorization/);
      expect(apiClient).toMatch(/X-Company-Id/i);
      expect(apiClient).toMatch(/X-Branch-Id/i);
      expect(apiClient).toMatch(/Accept-Language/i);
      expect(apiClient).toMatch(/\/auth\/refresh/);

      const i18n = readTextRel('apps/web/src/lib/i18n.ts');
      expect(i18n).toMatch(/@erp\/shared\/i18n/);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'serves HTTP 200 on /en (or redirect to /en/login) with lang="en", dir="ltr", and zero Google CDNs',
    async () => {
      const { status, html } = await fetchFollowLocaleRedirect('/en');
      expect(status).toBe(200);
      expect(html.length).toBeGreaterThan(100);
      expect(html).toMatch(/<html[^>]*lang=["']en["']/i);
      expect(html).toMatch(/<html[^>]*dir=["']ltr["']/i);
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com|googletagmanager\.com/i);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'serves HTTP 200 on /ar (or redirect to /ar/login) with lang="ar", dir="rtl", and Arabic UTF-8 text',
    async () => {
      const { status, html } = await fetchFollowLocaleRedirect('/ar');
      expect(status).toBe(200);
      expect(html).toMatch(/<html[^>]*lang=["']ar["']/i);
      expect(html).toMatch(/<html[^>]*dir=["']rtl["']/i);
      expect(html).toMatch(/[\u0600-\u06FF]/);
    },
  );
});
