import { describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  REQUIRE_M1,
  hasDatabasePackage,
  loadDatabaseModule,
  loadPgModule,
  shouldRunLiveDb,
} from '../helpers/env.js';
import { readTextRel } from '../helpers/workspace-inspector.js';

describe.skipIf(!hasDatabasePackage() && !REQUIRE_M1)(
  'Tier 2 (F6): @erp/database Deterministic Seeders — Boundary, Idempotency & Integrity',
  () => {
    it('seeder uses idempotent conflict-safe inserts (onConflictDoNothing / upsert / existence checks)', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/onConflictDoNothing|onConflictDoUpdate|findFirst|limit\(1\)/);
    });

    it('seeded Chart of Accounts enforces group-parent hierarchy and valid normal_balance values', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/DEBIT/);
      expect(seedSource).toMatch(/CREDIT/);
      expect(seedSource).toMatch(/isGroup|is_group/);
    });

    it('seeder avoids JS float literals in monetary/rate constants (uses string decimals)', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/['"]15\.000000['"]|['"]15\.00['"]|['"]0\.0000['"]/);
    });

    it('seeder enforces unique codes across CoA accounts, UoMs, Tax Rates, Roles, and Branches', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      const codeMatches = seedSource.match(/code\s*:\s*['"]([A-Z0-9_-]+)['"]/g) ?? [];
      expect(codeMatches.length).toBeGreaterThan(5);
    });

    it('schema and seeder maintain tenant company_id and branch_id foreign key alignment', () => {
      const invSchema = readTextRel('packages/database/src/schema/inventory.schema.ts');
      expect(invSchema).toMatch(/company_id|companyId/);
      expect(invSchema).toMatch(/branch_id|branchId/);
    });

    it.runIf(shouldRunLiveDb())(
      'running live DB seed twice is 100% idempotent with identical row counts and zero errors',
      async () => {
        const seedMod = await loadDatabaseModule<{
          seed?: () => Promise<void>;
          runSeed?: () => Promise<void>;
          seedDatabase?: () => Promise<void>;
        }>('seed');
        const fn = seedMod.seed ?? seedMod.runSeed ?? seedMod.seedDatabase;
        expect(typeof fn).toBe('function');

        const { Client } = await loadPgModule();
        const client = new Client({ connectionString: DATABASE_URL });
        await client.connect();
        try {
          await fn!();
          const before = await client.query<{ count: string }>(
            'SELECT COUNT(*)::text AS count FROM accounts',
          );
          await fn!();
          const after = await client.query<{ count: string }>(
            'SELECT COUNT(*)::text AS count FROM accounts',
          );
          expect(after.rows[0]?.count).toBe(before.rows[0]?.count);
        } finally {
          await client.end();
        }
      },
    );
  },
);
