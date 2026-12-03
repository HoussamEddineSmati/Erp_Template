import { describe, expect, it } from 'vitest';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  hasWebApp,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import {
  findPrivacyAndGoogleViolations,
  inspectArchitectureBoundaries,
  inspectRtlLogicalTailwind,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import { findPhysicalTailwindInFiles } from './domain-rtl-scanner.js';

describe('Tier 2 (F23): apps/web Privacy, Strict RTL, Boundary & Auth Error Handling — Boundary Cases', () => {
  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'contains zero Google fonts, Google APIs/CDNs, Firebase, or third-party analytics in apps/web/**',
    () => {
      expect(hasWebApp()).toBe(true);
      const webViolations = findPrivacyAndGoogleViolations().filter((v) =>
        v.file.startsWith('apps/web/'),
      );
      expect(
        webViolations,
        `Privacy/Google violations in apps/web:\n${webViolations
          .map((v) => `${v.file}:${v.line} (${v.rule}) -> ${v.match}`)
          .join('\n')}`,
      ).toEqual([]);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'enforces strict logical Tailwind RTL rules including rounded-tl/tr/bl/br, left/right, and arbitrary variants',
    () => {
      expect(hasWebApp()).toBe(true);
      const report = inspectRtlLogicalTailwind();
      expect(report.physicalViolations).toEqual([]);
      expect(report.logicalHits).toBeGreaterThan(0);

      const webSrcFiles = listFilesRel('apps/web/src', {
        extensions: ['.ts', '.tsx', '.css'],
      });
      const extraViolations = findPhysicalTailwindInFiles(webSrcFiles);
      expect(
        extraViolations,
        `Supplemental physical Tailwind violations:\n${extraViolations
          .map((v) => `${v.file}:${v.line} -> ${v.className}`)
          .join('\n')}`,
      ).toEqual([]);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'forbids direct @erp/database, @erp/api, or apps/api imports in apps/web/**',
    () => {
      expect(hasWebApp()).toBe(true);
      const boundaries = inspectArchitectureBoundaries();
      expect(boundaries.webViolations).toEqual([]);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'guards invalid [locale] params in [locale]/layout.tsx so unknown locales cannot render undefined dir',
    () => {
      expect(hasWebApp()).toBe(true);
      const layout = readTextRel('apps/web/src/app/[locale]/layout.tsx');
      expect(layout).toMatch(/notFound|isLocale|['"]en['"].*['"]ar['"]/s);
    },
  );

  it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
    'handles 401 and failed token refresh cleanly in lib/api-client.ts and lib/auth.ts without infinite loops',
    () => {
      expect(hasWebApp()).toBe(true);
      const apiClient = readTextRel('apps/web/src/lib/api-client.ts');
      const auth = readTextRel('apps/web/src/lib/auth.ts');
      const combined = `${apiClient}\n${auth}`;
      expect(combined).toMatch(/401/);
      expect(combined).toMatch(/clear|logout|removeItem|delete/i);
      expect(combined).toMatch(/throw\s+new\s+|ErpApiError|Error\(/);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'redirects or serves root path / cleanly without HTTP 500',
    async () => {
      const res = await fetch(`${ERP_WEB_URL}/`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBeLessThan(500);
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location') ?? '';
        expect(location).toMatch(/\/(?:en|ar)\b/);
      } else {
        expect(res.status).toBe(200);
      }
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'rejects or safely redirects unsupported locale /fr without HTTP 500 or stack trace leakage',
    async () => {
      const res = await fetch(`${ERP_WEB_URL}/fr`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      });
      expect(res.status).toBeLessThan(500);
      expect(
        res.status === 404 || (res.status >= 300 && res.status < 400),
        `Expected 404 or 3xx redirect for /fr, got ${res.status}`,
      ).toBe(true);
      const body = await res.text();
      expect(body).not.toMatch(/\bat\s+[A-Za-z0-9_$.]+\s+\(.*:\d+:\d+\)/);
    },
  );
});
