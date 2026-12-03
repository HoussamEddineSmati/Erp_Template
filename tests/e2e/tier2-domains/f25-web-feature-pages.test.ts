import { describe, expect, it } from 'vitest';
import {
  ERP_WEB_URL,
  REQUIRE_FULL_APP,
  hasWebApp,
  shouldRunLiveWeb,
} from '../helpers/env.js';
import {
  existsRel,
  inspectRtlLogicalTailwind,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';
import {
  FLOAT_MONETARY_MATH_REGEX,
  findPhysicalTailwindInFiles,
  stripTsComments,
} from './domain-rtl-scanner.js';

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

function getLocaleAppFiles(): string[] {
  return listFilesRel('apps/web/src/app/[locale]', {
    extensions: ['.ts', '.tsx'],
  });
}

describe('Tier 2 (F25): apps/web Feature Pages RTL, Auth Guard, Float & Error Safety — Boundary Cases', () => {
  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'contains zero physical directional Tailwind classes across all [locale] feature pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const report = inspectRtlLogicalTailwind();
      const pageViolations = report.physicalViolations.filter((v) =>
        v.file.startsWith('apps/web/src/app/[locale]/'),
      );
      expect(pageViolations).toEqual([]);

      const extraViolations = findPhysicalTailwindInFiles(getLocaleAppFiles());
      expect(
        extraViolations,
        `Physical Tailwind violations in feature pages:\n${extraViolations
          .map((v) => `${v.file}:${v.line} -> ${v.className}`)
          .join('\n')}`,
      ).toEqual([]);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'forbids @erp/database, @erp/api, next/font/google, and analytics imports across all feature pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      for (const file of getLocaleAppFiles()) {
        const src = readTextRel(file);
        expect(src, `${file} must not import @erp/database or @erp/api`).not.toMatch(
          /@erp\/database|@erp\/api|apps\/api/,
        );
        expect(src, `${file} must not reference Google/analytics`).not.toMatch(
          /next\/font\/google|fonts\.(googleapis|gstatic)\.com|googletagmanager|google-analytics/i,
        );
      }
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'avoids raw JS Number/parseFloat monetary multiplication inside commercial and accounting feature pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const domainPages = getLocaleAppFiles().filter((f) =>
        /sales|purchasing|treasury|accounting/.test(f),
      );
      expect(domainPages.length).toBeGreaterThan(0);
      for (const file of domainPages) {
        const stripped = stripTsComments(file, readTextRel(file));
        expect(stripped, `${file} must not perform raw float monetary math`).not.toMatch(
          FLOAT_MONETARY_MATH_REGEX,
        );
      }
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'enforces authentication guard redirecting unauthenticated users to localized login route',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const guardFiles = [
        ...getLocaleAppFiles(),
        ...(existsRel('apps/web/src/middleware.ts') ? ['apps/web/src/middleware.ts'] : []),
        ...(existsRel('apps/web/src/lib/auth.ts') ? ['apps/web/src/lib/auth.ts'] : []),
      ];
      const combined = guardFiles.map((f) => readTextRel(f)).join('\n');
      expect(combined).toMatch(/login/);
      expect(combined).toMatch(/router\.replace|router\.push|redirect|NextResponse\.redirect/);
    },
  );

  it.runIf(hasWebFeaturePages() || REQUIRE_FULL_APP)(
    'handles API loading, empty, and error states cleanly across feature pages',
    () => {
      expect(hasWebFeaturePages()).toBe(true);
      const pages = getLocaleAppFiles().filter((f) => f.endsWith('page.tsx'));
      const combined = pages.map((p) => readTextRel(p)).join('\n');
      expect(combined).toMatch(/catch|error/i);
      expect(combined).toMatch(/loading|isLoading/i);
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'serves unauthenticated protected routes safely without HTTP 500, stack traces, or raw SQL leaks',
    async () => {
      const protectedRoutes = [
        '/en/dashboard',
        '/en/accounting/journal-entries',
        '/en/platform/users',
      ];
      for (const route of protectedRoutes) {
        const res = await fetch(`${ERP_WEB_URL}${route}`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        expect(res.status, `Route ${route} returned 5xx`).toBeLessThan(500);
        const body = await res.text();
        expect(body).not.toMatch(/\bat\s+[A-Za-z0-9_$.]+\s+\(.*:\d+:\d+\)/);
        expect(body).not.toMatch(/SELECT\s+.+\s+FROM\s+/i);
      }
    },
  );

  it.runIf(shouldRunLiveWeb())(
    'preserves /ar Arabic RTL locale (dir="rtl", lang="ar") without downgrading to /en or embedding Google CDNs',
    async () => {
      for (const route of ['/ar/login', '/ar/dashboard']) {
        const initial = await fetch(`${ERP_WEB_URL}${route}`, {
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        expect(initial.status).toBeLessThan(500);

        let html = '';
        if (initial.status >= 300 && initial.status < 400) {
          const location = initial.headers.get('location') ?? '';
          expect(location).toMatch(/\/ar\b/);
          const target = location.startsWith('http')
            ? location
            : `${ERP_WEB_URL}${location.startsWith('/') ? location : `/${location}`}`;
          const followed = await fetch(target, { signal: AbortSignal.timeout(5000) });
          expect(followed.status).toBe(200);
          html = await followed.text();
        } else {
          expect(initial.status).toBe(200);
          html = await initial.text();
        }

        expect(html).toMatch(/<html[^>]*lang=["']ar["']/i);
        expect(html).toMatch(/<html[^>]*dir=["']rtl["']/i);
        expect(html).not.toMatch(/fonts\.(googleapis|gstatic)\.com|googletagmanager\.com/i);
      }
    },
  );
});
