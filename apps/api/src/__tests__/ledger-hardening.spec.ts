import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CORE_PERMISSIONS, ALL_CORE_PERMISSIONS } from '@erp/shared';
import {
  SEED_DOC_TYPES,
  buildCorePermissionRows,
  roleGrantsPermission,
} from '@erp/database/seed';
import { STANDARD_DOC_TYPES } from '../modules/core/sequences/sequences.service';

const DB_SRC = resolve(__dirname, '../../../../packages/database/src');

describe('ledger hardening: seed, permissions and DB-level protection (Tier 5 / R2)', () => {
  it('the seed provisions exactly the standard doc types (incl. the dedicated STKR reversal series)', () => {
    expect([...SEED_DOC_TYPES].sort()).toEqual([...STANDARD_DOC_TYPES].sort());
    expect(STANDARD_DOC_TYPES).toContain('STKR');
  });

  it('accounting:journal:post_control is appended last, seeded to ADMIN and FINANCE_MANAGER only', () => {
    const code = CORE_PERMISSIONS.accounting.journalPostControl;
    expect(code).toBe('accounting:journal:post_control');
    expect(ALL_CORE_PERMISSIONS[ALL_CORE_PERMISSIONS.length - 1]).toBe(code);
    // existing catalog rows keep their positions (and therefore their deterministic IDs)
    expect(buildCorePermissionRows().map((r) => r.code)).toEqual([...ALL_CORE_PERMISSIONS]);

    expect(roleGrantsPermission('ADMIN', code)).toBe(true);
    expect(roleGrantsPermission('FINANCE_MANAGER', code)).toBe(true);
    for (const role of [
      'ACCOUNTANT',
      'INVENTORY_MANAGER',
      'SALES_USER',
      'PURCHASING_USER',
      'BRANCH_CLERK',
    ]) {
      expect(roleGrantsPermission(role, code)).toBe(false);
    }
    // the exclusion is surgical: accountants keep every other accounting permission
    expect(roleGrantsPermission('ACCOUNTANT', 'accounting:journal:post')).toBe(true);
    expect(roleGrantsPermission('ACCOUNTANT', 'accounting:journal:reverse')).toBe(true);
  });

  it('seeded chart of accounts carries the FX gain/loss and inventory-adjustment accounts treasury and inventory resolve by sub-type', () => {
    const seed = readFileSync(resolve(DB_SRC, 'seed.ts'), 'utf8');
    for (const subType of ['FX_GAIN', 'FX_LOSS', 'INVENTORY_ADJ', 'INVENTORY', 'RECEIVABLE', 'PAYABLE', 'GRNI']) {
      expect(seed).toContain(`subType: '${subType}'`);
    }
  });

  it('harden.sql installs append-only triggers on every ledger table and allows only POSTED -> REVERSED on journal_entries', () => {
    const sqlText = readFileSync(resolve(DB_SRC, 'harden.sql'), 'utf8');
    for (const table of ['journal_entry_lines', 'stock_ledger_entries', 'audit_logs']) {
      expect(sqlText).toMatch(
        new RegExp(`BEFORE UPDATE OR DELETE ON ${table}\\s+FOR EACH ROW EXECUTE FUNCTION erp_forbid_ledger_mutation`),
      );
      expect(sqlText).toMatch(new RegExp(`BEFORE TRUNCATE ON ${table}`));
    }
    expect(sqlText).toMatch(/BEFORE UPDATE OR DELETE ON journal_entries\s+FOR EACH ROW EXECUTE FUNCTION erp_guard_journal_entries/);
    expect(sqlText).toContain("OLD.status = 'POSTED'");
    expect(sqlText).toContain("NEW.status = 'REVERSED'");
    expect(sqlText).toContain('NEW.reversed_by_entry_id IS NOT NULL');
    expect(sqlText).toContain('c.reversal_of_entry_id = OLD.id');
    // idempotent: every trigger is dropped before being (re)created, functions are CREATE OR REPLACE
    const creates = sqlText.match(/CREATE TRIGGER (\w+)/g) ?? [];
    const drops = sqlText.match(/DROP TRIGGER IF EXISTS (\w+)/g) ?? [];
    expect(creates.length).toBeGreaterThanOrEqual(8);
    expect(drops.length).toBe(creates.length);
    expect(sqlText).not.toMatch(/CREATE FUNCTION/);
  });

  it('db:seed does not depend on harden.sql and db:harden is wired as a package script', () => {
    const seed = readFileSync(resolve(DB_SRC, 'seed.ts'), 'utf8');
    expect(seed).not.toMatch(/harden/i);
    const pkg = JSON.parse(readFileSync(resolve(DB_SRC, '../package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts['db:harden']).toBe('tsx src/harden.ts');
  });

  it('schema: journal_entry_lines FK restricts deletes and a partial unique index guards one contra per entry', () => {
    const schema = readFileSync(resolve(DB_SRC, 'schema/accounting.schema.ts'), 'utf8');
    const lines = schema.slice(schema.indexOf("export const journalEntryLines"));
    expect(lines).toMatch(/journalEntryId: uuid\('journal_entry_id'\)\s+\.notNull\(\)\s+\.references\(\(\) => journalEntries\.id, \{ onDelete: 'restrict' \}\)/);
    expect(schema).not.toContain("onDelete: 'cascade'");
    expect(schema).toMatch(/uniqueIndex\('uq_journal_entries_reversal_of'\)\s+\.on\(t\.reversalOfEntryId\)\s+\.where\(sql`\$\{t\.reversalOfEntryId\} IS NOT NULL`\)/);
  });
});
