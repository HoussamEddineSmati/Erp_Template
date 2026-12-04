import { describe, expect, it } from 'vitest';
import {
  REQUIRE_M1,
  hasAnyWorkspaceArtifact,
  hasApiApp,
  hasRootConfigs,
  hasWebApp,
} from '../helpers/env.js';
import {
  checkTelemetryDisabled,
  existsRel,
  findPrivacyAndGoogleViolations,
  readJsonRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';

describe.skipIf(!hasAnyWorkspaceArtifact() && !REQUIRE_M1)(
  'Compliance 01: R5 Privacy, Zero Google Services & Telemetry Disabled',
  () => {
    it('contains zero references to next/font/google, Google APIs/CDNs, Firebase, or third-party analytics', () => {
      expect(hasAnyWorkspaceArtifact()).toBe(true);
      const violations = findPrivacyAndGoogleViolations();
      expect(
        violations,
        `Found R5 privacy/Google violations:\n${violations
          .map((v) => `${v.file}:${v.line} [${v.rule}] -> ${v.match}`)
          .join('\n')}`,
      ).toEqual([]);
    });

    it('configures NEXT_TELEMETRY_DISABLED=1 across root workspace configs', () => {
      expect(hasRootConfigs()).toBe(true);
      const telemetry = checkTelemetryDisabled();
      expect(telemetry.envExampleOk, telemetry.details.join('; ')).toBe(true);
      expect(telemetry.turboOrPkgOk, telemetry.details.join('; ')).toBe(true);
    });

    it('disables Turborepo telemetry (TURBO_TELEMETRY_DISABLED=1, DO_NOT_TRACK=1) in env example, turbo.json and root scripts', () => {
      expect(hasRootConfigs()).toBe(true);
      const envExample = readTextRel('.env.example');
      expect(envExample).toMatch(/^TURBO_TELEMETRY_DISABLED\s*=\s*["']?1["']?\s*$/m);
      expect(envExample).toMatch(/^DO_NOT_TRACK\s*=\s*["']?1["']?\s*$/m);

      const turbo = readJsonRel<{ globalEnv?: string[] }>('turbo.json');
      expect(turbo.globalEnv ?? []).toEqual(
        expect.arrayContaining(['TURBO_TELEMETRY_DISABLED', 'DO_NOT_TRACK']),
      );

      const rootPkg = readJsonRel<{ scripts?: Record<string, string> }>('package.json');
      const turboScripts = Object.entries(rootPkg.scripts ?? {}).filter(([, cmd]) =>
        /\bturbo\b/.test(cmd),
      );
      expect(turboScripts.length).toBeGreaterThan(0);
      for (const [name, cmd] of turboScripts) {
        expect(cmd, `root script "${name}" must disable turbo telemetry`).toMatch(
          /TURBO_TELEMETRY_DISABLED=1/,
        );
        expect(cmd, `root script "${name}" must set DO_NOT_TRACK=1`).toMatch(/DO_NOT_TRACK=1/);
      }
    });

    it('root and workspace package manifests ban Google/third-party auth & telemetry dependencies', () => {
      const bannedPackages = [
        '@next/third-parties',
        'firebase',
        'firebase-admin',
        'posthog-js',
        'posthog-node',
        'mixpanel',
        '@vercel/analytics',
        'googleapis',
        'google-auth-library',
        'passport-google-oauth20',
      ];

      const manifestPaths = [
        'package.json',
        'packages/shared/package.json',
        'packages/database/package.json',
        'apps/api/package.json',
        'apps/web/package.json',
      ].filter((p) => existsRel(p));

      expect(manifestPaths.length).toBeGreaterThan(0);

      for (const manifestPath of manifestPaths) {
        const pkg = readJsonRel<{
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        }>(manifestPath);
        const allDeps = {
          ...(pkg.dependencies ?? {}),
          ...(pkg.devDependencies ?? {}),
        };
        for (const banned of bannedPackages) {
          expect(
            allDeps[banned],
            `${manifestPath} must not depend on ${banned}`,
          ).toBeUndefined();
        }
      }
    });

    it.runIf(hasApiApp())(
      'apps/api uses self-hosted JWT/storage packages without Google/Firebase OAuth SDKs',
      () => {
        const apiPkg = readJsonRel<{ dependencies?: Record<string, string> }>(
          'apps/api/package.json',
        );
        const deps = apiPkg.dependencies ?? {};
        expect(deps['@nestjs/jwt'] ?? deps['jsonwebtoken']).toBeDefined();
        expect(deps['bcryptjs'] ?? deps['bcrypt']).toBeDefined();
      },
    );

    it.runIf(hasWebApp())(
      'apps/web next.config disables telemetry and does not configure remote Google font domains',
      () => {
        const telemetry = checkTelemetryDisabled();
        expect(telemetry.nextConfigOk, telemetry.details.join('; ')).toBe(true);
      },
    );
  },
);
