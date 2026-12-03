import { describe, expect, it } from 'vitest';
import {
  ar,
  en,
  getDictionary,
  getDirection,
  isLocale,
} from '../i18n';

function collectLeafKeys(
  obj: Record<string, unknown>,
  prefix = '',
): Array<{ key: string; value: unknown }> {
  const entries: Array<{ key: string; value: unknown }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafKeys(v as Record<string, unknown>, path));
    } else {
      entries.push({ key: path, value: v });
    }
  }
  return entries;
}

describe('@erp/shared bilingual EN/AR i18n', () => {
  it('resolves locales and LTR/RTL text directions', () => {
    expect(isLocale('en')).toBe(true);
    expect(isLocale('ar')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(getDirection('en')).toBe('ltr');
    expect(getDirection('ar')).toBe('rtl');
    expect(getDictionary('en')).toBe(en);
    expect(getDictionary('ar')).toBe(ar);
  });

  it('maintains 100% key parity and non-empty strings between EN and AR', () => {
    const enLeaves = collectLeafKeys(en as unknown as Record<string, unknown>);
    const arLeaves = collectLeafKeys(ar as unknown as Record<string, unknown>);

    expect(enLeaves.map((e) => e.key).sort()).toEqual(
      arLeaves.map((e) => e.key).sort(),
    );

    for (const leaf of [...enLeaves, ...arLeaves]) {
      expect(typeof leaf.value).toBe('string');
      expect((leaf.value as string).trim().length).toBeGreaterThan(0);
    }
  });
});
