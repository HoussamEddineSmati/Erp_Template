import { describe, expect, it } from 'vitest';
import { ALL_CORE_PERMISSIONS } from '@erp/shared/permissions';
import {
  buildCorePermissionRows,
  buildSampleVerticalPermissionRows,
  seedUuid,
} from '@erp/database/seed';

describe('seed permission catalog IDs', () => {
  const core = buildCorePermissionRows();
  const vertical = buildSampleVerticalPermissionRows();

  it('covers every core permission code exactly once with unique IDs', () => {
    expect(core.map((r) => r.code)).toEqual([...ALL_CORE_PERMISSIONS]);
    expect(new Set(core.map((r) => r.id)).size).toBe(core.length);
  });

  it('keeps sample-vertical permission IDs and codes disjoint from core', () => {
    expect(vertical.length).toBeGreaterThan(0);
    const coreIds = new Set(core.map((r) => r.id));
    const coreCodes = new Set(core.map((r) => r.code));
    for (const row of vertical) {
      expect(coreIds.has(row.id)).toBe(false);
      expect(coreCodes.has(row.code)).toBe(false);
    }
    expect(new Set(vertical.map((r) => r.id)).size).toBe(vertical.length);
  });

  it('stays disjoint even if the core catalog grows well beyond its current size', () => {
    const grownCoreIds = Array.from({ length: core.length + 500 }, (_, i) =>
      seedUuid('10000008', i + 1),
    );
    for (const row of vertical) {
      expect(grownCoreIds).not.toContain(row.id);
    }
  });
});
