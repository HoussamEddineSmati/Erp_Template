import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FINANCE_ADMIN_LABELS, getFinanceLabels } from '@/features/finance-admin/labels';

const SRC_ROOT = path.resolve(__dirname, '..');
const OWNED_DIRS = [
  path.join(SRC_ROOT, 'features', 'finance-admin'),
  path.join(SRC_ROOT, 'app', '[locale]', '(erp)', 'treasury'),
  path.join(SRC_ROOT, 'app', '[locale]', '(erp)', 'accounting'),
  path.join(SRC_ROOT, 'app', '[locale]', '(erp)', 'platform'),
];

function collect(dir: string): string[] {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collect(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('finance-admin bilingual labels', () => {
  it('exposes identical keys for en and ar with no empty values', () => {
    const enKeys = Object.keys(FINANCE_ADMIN_LABELS.en).sort();
    const arKeys = Object.keys(FINANCE_ADMIN_LABELS.ar).sort();
    expect(arKeys).toEqual(enKeys);
    for (const key of enKeys) {
      expect(FINANCE_ADMIN_LABELS.en[key as keyof typeof FINANCE_ADMIN_LABELS.en].trim()).not.toBe('');
      expect(FINANCE_ADMIN_LABELS.ar[key as keyof typeof FINANCE_ADMIN_LABELS.ar].trim()).not.toBe('');
    }
  });

  it('uses Arabic script in Arabic labels and resolves by locale', () => {
    expect(getFinanceLabels('ar').trialBalanceTitle).toMatch(/[؀-ۿ]/);
    expect(getFinanceLabels('en').trialBalanceTitle).toBe('Trial Balance');
  });
});

describe('finance-admin source compliance', () => {
  const files = OWNED_DIRS.flatMap(collect);
  const physical = /(?:^|[\s"'`:])(?:-?)(?:ml|mr|pl|pr)-[\w[]|(?:^|[\s"'`:])(?:left|right)-[\w[]|text-(?:left|right)\b|border-[lr](?:-|\s|"|')|rounded-[lr](?:-|\s|"|')/;
  const floatMath =
    /(?:Number|parseFloat)\s*\((?:\([^()]*\)|[^()])*\)\s*[*/+-]|[*/+-]\s*(?:Number|parseFloat)\s*\(/;

  it('finds the owned source files', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it('uses only logical Tailwind classes', () => {
    for (const file of files.filter((f) => f.endsWith('.tsx'))) {
      expect(fs.readFileSync(file, 'utf8'), file).not.toMatch(physical);
    }
  });

  it('contains no float money math and no external/analytics references', () => {
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(floatMath);
      expect(src, file).not.toMatch(/googleapis|gstatic|googletagmanager|next\/font\/google|@erp\/(api|database)/);
    }
  });
});
