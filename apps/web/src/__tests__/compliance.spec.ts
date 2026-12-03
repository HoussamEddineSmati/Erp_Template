import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_ROOT = path.resolve(__dirname, '../..');
const SRC_ROOT = path.join(WEB_ROOT, 'src');

function collectFiles(dir: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next') {
        continue;
      }
      results.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

describe('M5 R4 RTL & R5 Privacy Compliance', () => {
  it('configures NEXT_TELEMETRY_DISABLED=1 in next.config.mjs and package.json', () => {
    const nextConfig = fs.readFileSync(path.join(WEB_ROOT, 'next.config.mjs'), 'utf8');
    const pkgJson = fs.readFileSync(path.join(WEB_ROOT, 'package.json'), 'utf8');

    expect(nextConfig).toContain('NEXT_TELEMETRY_DISABLED');
    expect(pkgJson).toContain('NEXT_TELEMETRY_DISABLED=1');
  });

  it('contains zero Google fonts, Google SDKs/CDNs, or third-party analytics', () => {
    const bannedTokens = [
      ['next', 'font', 'google'].join('/'),
      ['fonts', 'googleapis', 'com'].join('.'),
      ['fonts', 'gstatic', 'com'].join('.'),
      ['googletagmanager', 'com'].join('.'),
      ['google-analytics', 'com'].join('.'),
      ['@next', 'third-parties', 'google'].join('/'),
      ['post', 'hog'].join(''),
      ['mix', 'panel'].join(''),
    ];

    const files = [
      path.join(WEB_ROOT, 'package.json'),
      path.join(WEB_ROOT, 'next.config.mjs'),
      ...collectFiles(SRC_ROOT, ['.ts', '.tsx', '.css']),
    ];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8').toLowerCase();
      for (const token of bannedTokens) {
        expect(content, `Banned privacy token "${token}" found in ${file}`).not.toContain(
          token,
        );
      }
    }
  });

  it('uses logical Tailwind CSS only with zero physical directional classes across src/', () => {
    const physicalPrefixes = ['ml', 'mr', 'pl', 'pr', 'left', 'right'].join('|');
    const physicalTerms = [
      ['text', 'left'].join('-'),
      ['text', 'right'].join('-'),
      ['border', 'l'].join('-'),
      ['border', 'r'].join('-'),
      ['rounded', 'l'].join('-'),
      ['rounded', 'r'].join('-'),
    ].join('|');

    const physicalRegex = new RegExp(
      `(?:^|[\\s"'\\\`])((?:(?:sm|md|lg|xl|2xl|hover|focus|rtl|ltr|print):)*?(?:-?(?:${physicalPrefixes})-[a-z0-9\\[\\]./-]+|(?:${physicalTerms})(?:-[a-z0-9\\[\\]./-]+)?))(?=$|[\\s"'\\\`])`,
      'g',
    );

    const files = collectFiles(SRC_ROOT, ['.ts', '.tsx', '.css']);
    const violations: string[] = [];

    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      physicalRegex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = physicalRegex.exec(content)) !== null) {
        if (match[1]) {
          violations.push(`${path.relative(WEB_ROOT, file)}: ${match[1]}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('never imports backend database or api packages inside apps/web', () => {
    const bannedImports = [
      ['@erp', 'database'].join('/'),
      ['@erp', 'api'].join('/'),
      ['apps', 'api'].join('/'),
      ['packages', 'database'].join('/'),
    ];

    const files = collectFiles(SRC_ROOT, ['.ts', '.tsx']);
    for (const file of files) {
      if (file === __filename) {
        continue;
      }
      const content = fs.readFileSync(file, 'utf8');
      for (const banned of bannedImports) {
        expect(content, `Forbidden backend import "${banned}" in ${file}`).not.toContain(
          banned,
        );
      }
    }
  });
});
