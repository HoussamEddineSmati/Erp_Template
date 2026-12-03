import { describe, expect, it } from 'vitest';
import { REQUIRE_FULL_APP, hasWebApp } from '../helpers/env.js';
import {
  inspectRtlLogicalTailwind,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';

describe.skipIf(!hasWebApp() && !REQUIRE_FULL_APP)(
  'Compliance 02: Bilingual EN/AR RTL Logical Tailwind CSS & Self-Hosted Fonts',
  () => {
    it('apps/web/src contains zero physical directional Tailwind classes (ml/mr/pl/pr/text-left/text-right/border-l/r/rounded-l/r)', () => {
      expect(hasWebApp()).toBe(true);
      const report = inspectRtlLogicalTailwind();
      expect(report.scannedFiles).toBeGreaterThan(0);
      expect(
        report.physicalViolations,
        `Found physical directional CSS classes:\n${report.physicalViolations
          .map((v) => `${v.file}:${v.line} -> ${v.className}`)
          .join('\n')}`,
      ).toEqual([]);
    });

    it('apps/web/src actively uses logical RTL Tailwind classes (ms-*, me-*, ps-*, pe-*, text-start, text-end)', () => {
      const report = inspectRtlLogicalTailwind();
      expect(report.logicalHits).toBeGreaterThan(0);
    });

    it('locale layout configures dir="ltr" for English and dir="rtl" for Arabic', () => {
      const report = inspectRtlLogicalTailwind();
      expect(report.localeLayoutChecks.layoutFound).toBe(true);
      expect(report.localeLayoutChecks.hasLtrEn).toBe(true);
      expect(report.localeLayoutChecks.hasRtlAr).toBe(true);
    });

    it('apps/web/src never imports next/font/google or links external font CDNs', () => {
      const webFiles = listFilesRel('apps/web/src', {
        extensions: ['.ts', '.tsx', '.css', '.scss'],
      });
      expect(webFiles.length).toBeGreaterThan(0);

      for (const file of webFiles) {
        const content = readTextRel(file);
        expect(content, `${file} must not import next/font/google`).not.toMatch(
          /next\/font\/google/,
        );
        expect(content, `${file} must not reference Google Fonts CDN`).not.toMatch(
          /fonts\.(googleapis|gstatic)\.com/i,
        );
      }
    });
  },
);
