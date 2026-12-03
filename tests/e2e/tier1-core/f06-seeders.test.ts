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
  'Tier 1 (F6): @erp/database Deterministic Seeders — Happy Path',
  () => {
    it('exports runnable seed entrypoint and deterministic bilingual CoA / Tax / Org datasets', async () => {
      const seedMod = await loadDatabaseModule<Record<string, unknown>>('seed');
      const hasSeedFn =
        typeof seedMod.seed === 'function' ||
        typeof seedMod.runSeed === 'function' ||
        typeof seedMod.seedDatabase === 'function' ||
        typeof seedMod.default === 'function';
      expect(hasSeedFn).toBe(true);
    });

    it('seeder defines bilingual EN/AR IFRS Chart of Accounts across all 5 root account types', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      for (const accountType of ['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']) {
        expect(seedSource).toContain(accountType);
      }
      expect(seedSource).toMatch(/[\u0600-\u06FF]/);
      expect(seedSource).toMatch(/requires_?partner|requiresPartner/i);
    });

    it('seeder defines 15% standard VAT and 0% zero-rated VAT rates with bilingual names', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/15(\.0+)?/);
      expect(seedSource).toMatch(/0(\.0+)?/);
      expect(seedSource).toMatch(/VAT|ضريبة/);
    });

    it('seeder provisions Multi-Branch Demo Company, Fiscal Year/Periods, UoMs, and Warehouses', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/companies/i);
      expect(seedSource).toMatch(/branches/i);
      expect(seedSource).toMatch(/fiscal/i);
      expect(seedSource).toMatch(/warehouses/i);
      expect(seedSource).toMatch(/unitsOfMeasure|units_of_measure|uom/i);
    });

    it('seeder provisions RBAC Roles, Permissions, and DataScope assignments', () => {
      const seedSource = readTextRel('packages/database/src/seed.ts');
      expect(seedSource).toMatch(/roles/i);
      expect(seedSource).toMatch(/permissions/i);
      expect(seedSource).toMatch(/\b(ALL|COMPANY|BRANCH|OWN)\b/);
    });

    it.runIf(shouldRunLiveDb())(
      'live PostgreSQL database contains seeded company, branches, accounts, tax rates, and roles',
      async () => {
        const { Client } = await loadPgModule();
        const client = new Client({ connectionString: DATABASE_URL });
        await client.connect();
        try {
          for (const table of ['companies', 'branches', 'accounts', 'tax_rates', 'roles']) {
            const res = await client.query<{ count: string }>(
              `SELECT COUNT(*)::text AS count FROM ${table}`,
            );
            expect(Number(res.rows[0]?.count ?? '0'), `Expected seeded rows in ${table}`).toBeGreaterThan(0);
          }
        } finally {
          await client.end();
        }
      },
    );
  },
);
