import { describe, expect, it } from 'vitest';
import { REQUIRE_M1, hasDatabasePackage } from '../helpers/env.js';
import {
  EXPECTED_SCHEMA_FILES,
  existsRel,
  inspectDrizzleNumericPrecision,
  listFilesRel,
  readTextRel,
} from '../helpers/workspace-inspector.js';

describe.skipIf(!hasDatabasePackage() && !REQUIRE_M1)(
  'Compliance 03: @erp/database 7 Drizzle Schemas, NUMERIC(19,4)/(19,6) Precision & custom_data',
  () => {
    it('contains all 7 modular Drizzle schema files under packages/database/src/schema/', () => {
      expect(hasDatabasePackage()).toBe(true);
      const report = inspectDrizzleNumericPrecision();
      expect(report.missingSchemaFiles).toEqual([]);
      expect(report.schemaFilesFound).toEqual([...EXPECTED_SCHEMA_FILES]);
    });

    it('contains required database package entrypoints, drizzle.config.ts, seed.ts, and migrations', () => {
      expect(existsRel('packages/database/drizzle.config.ts')).toBe(true);
      expect(existsRel('packages/database/src/index.ts')).toBe(true);
      expect(existsRel('packages/database/src/client.ts')).toBe(true);
      expect(existsRel('packages/database/src/seed.ts')).toBe(true);

      const migrationFiles = listFilesRel('packages/database/migrations');
      expect(migrationFiles.length).toBeGreaterThan(0);
    });

    it('defines >= 34 normalized pgTable schemas covering core ERP tables', () => {
      const report = inspectDrizzleNumericPrecision();
      expect(report.tableNames.length).toBeGreaterThanOrEqual(34);

      const requiredTables = [
        'companies',
        'branches',
        'fiscal_years',
        'fiscal_periods',
        'users',
        'roles',
        'permissions',
        'document_sequences',
        'workflow_definitions',
        'audit_logs',
        'custom_field_definitions',
        'items',
        'partners',
        'warehouses',
        'stock_balances',
        'stock_ledger_entries',
        'sales_documents',
        'purchase_documents',
        'payment_entries',
        'accounts',
        'journal_entries',
        'journal_entry_lines',
      ];
      for (const table of requiredTables) {
        expect(report.tableNames, `Missing table ${table}`).toContain(table);
      }
    });

    it('enforces zero floating-point columns and exact NUMERIC(19,4) money / NUMERIC(19,6) qty & FX precision', () => {
      const report = inspectDrizzleNumericPrecision();
      expect(report.numericColumnsChecked).toBeGreaterThan(0);
      expect(
        report.violations,
        `Drizzle precision violations:\n${report.violations
          .map((v) => `${v.file}:${v.column} (${v.kind}) found ${v.found}, expected ${v.expected}`)
          .join('\n')}`,
      ).toEqual([]);
    });

    it('includes custom_data JSONB extensibility columns on core extensible entities', () => {
      const extensibleExpectations: Array<{ file: string; tableHint: string }> = [
        { file: 'packages/database/src/schema/master-data.schema.ts', tableHint: 'items & partners' },
        { file: 'packages/database/src/schema/commercial.schema.ts', tableHint: 'sales/purchase/payment docs' },
        { file: 'packages/database/src/schema/accounting.schema.ts', tableHint: 'journal_entries' },
      ];

      for (const item of extensibleExpectations) {
        const src = readTextRel(item.file);
        expect(
          src,
          `${item.file} (${item.tableHint}) must define custom_data JSONB column`,
        ).toMatch(/jsonb\s*\(\s*['"]custom_data['"]\s*\)/);
      }
    });
  },
);
