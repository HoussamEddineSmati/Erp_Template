import { describe, expect, it } from 'vitest';
import { REQUIRE_FULL_APP, hasApiApp, hasSharedPackage, hasWebApp } from '../helpers/env.js';
import { inspectArchitectureBoundaries } from '../helpers/workspace-inspector.js';

describe.skipIf(!hasApiApp() && !hasSharedPackage() && !hasWebApp() && !REQUIRE_FULL_APP)(
  'Compliance 05: Strict 60/40 Dependency Boundary Enforcement',
  () => {
    it.runIf(hasApiApp() || REQUIRE_FULL_APP)(
      'modules/core/* never imports modules/domains/* or modules/verticals/*',
      () => {
        expect(hasApiApp()).toBe(true);
        const result = inspectArchitectureBoundaries();
        expect(
          result.coreViolations,
          `Core boundary violations:\n${result.coreViolations
            .map((v) => `${v.file} imports ${v.specifier}`)
            .join('\n')}`,
        ).toEqual([]);
      },
    );

    it.runIf(hasApiApp() || REQUIRE_FULL_APP)(
      'modules/domains/* never imports modules/verticals/*',
      () => {
        expect(hasApiApp()).toBe(true);
        const result = inspectArchitectureBoundaries();
        expect(
          result.domainViolations,
          `Domain->Vertical boundary violations:\n${result.domainViolations
            .map((v) => `${v.file} imports ${v.specifier}`)
            .join('\n')}`,
        ).toEqual([]);
      },
    );

    it('packages/shared and packages/database never import apps/api or apps/web', () => {
      const result = inspectArchitectureBoundaries();
      expect(
        result.sharedDbViolations,
        `Package->App boundary violations:\n${result.sharedDbViolations
          .map((v) => `${v.file} imports ${v.specifier}`)
          .join('\n')}`,
      ).toEqual([]);
    });

    it.runIf(hasWebApp() || REQUIRE_FULL_APP)(
      'apps/web never imports @erp/database or apps/api directly',
      () => {
        expect(hasWebApp()).toBe(true);
        const result = inspectArchitectureBoundaries();
        expect(
          result.webViolations,
          `Web->DB/API boundary violations:\n${result.webViolations
            .map((v) => `${v.file} imports ${v.specifier}`)
            .join('\n')}`,
        ).toEqual([]);
      },
    );
  },
);
