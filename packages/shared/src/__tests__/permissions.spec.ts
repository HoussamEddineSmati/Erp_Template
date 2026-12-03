import { describe, expect, it } from 'vitest';
import {
  ALL_CORE_PERMISSIONS,
  CORE_PERMISSIONS,
  hasPermission,
  resolveEffectiveScope,
} from '../permissions';

describe('@erp/shared permissions & data scope', () => {
  it('matches exact and wildcard module/resource permissions', () => {
    expect(
      hasPermission(
        [CORE_PERMISSIONS.sales.invoiceRead],
        CORE_PERMISSIONS.sales.invoiceRead,
      ),
    ).toBe(true);
    expect(hasPermission(['*:*:*'], CORE_PERMISSIONS.accounting.journalPost)).toBe(
      true,
    );
    expect(hasPermission(['sales:*:*'], CORE_PERMISSIONS.sales.invoicePost)).toBe(
      true,
    );
    expect(
      hasPermission(['sales:invoice:*'], CORE_PERMISSIONS.sales.invoicePrint),
    ).toBe(true);
    expect(
      hasPermission(['sales:invoice:read'], CORE_PERMISSIONS.sales.invoicePost),
    ).toBe(false);
    expect(hasPermission(['sales:invoice:read'], 'invalid')).toBe(false);
  });

  it('has unique well-formed module:resource:action permission codes', () => {
    const unique = new Set(ALL_CORE_PERMISSIONS);
    expect(unique.size).toBe(ALL_CORE_PERMISSIONS.length);
    for (const code of ALL_CORE_PERMISSIONS) {
      expect(code.split(':').length).toBe(3);
    }
  });

  it('resolves the widest effective DataScope (ALL > COMPANY > BRANCH > OWN)', () => {
    expect(resolveEffectiveScope([])).toBe('OWN');
    expect(resolveEffectiveScope(['OWN', 'BRANCH'])).toBe('BRANCH');
    expect(resolveEffectiveScope(['BRANCH', 'COMPANY', 'OWN'])).toBe('COMPANY');
    expect(resolveEffectiveScope(['OWN', 'ALL', 'COMPANY'])).toBe('ALL');
  });
});
