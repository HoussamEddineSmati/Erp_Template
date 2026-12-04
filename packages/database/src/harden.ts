import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { createPool } from './client';

/**
 * Applies `harden.sql` (append-only triggers on the ledger tables).
 *
 * `db:push` does not create triggers, so run `pnpm --filter @erp/database db:harden`
 * after every `db:push`. The script is idempotent. `db:seed` does not depend on it.
 */
export const HARDEN_SQL_PATH = resolve(__dirname, '..', 'src', 'harden.sql');

export function readHardenSql(): string {
  return readFileSync(HARDEN_SQL_PATH, 'utf8');
}

function resolveDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL;
  if (configured !== undefined && configured.trim() !== '') {
    return configured;
  }
  // The dev default is only acceptable for development/test (same rule as the API's env.ts):
  // an unset/unknown NODE_ENV must never silently harden (or touch) the default local database.
  const nodeEnv = (process.env.NODE_ENV ?? '').trim();
  if (nodeEnv === 'development' || nodeEnv === 'test') {
    return 'postgresql://erp:erp_dev_password@localhost:5432/erp_db';
  }
  throw new Error(
    'DATABASE_URL is required (the dev default is only used when NODE_ENV is "development" or "test")',
  );
}

export async function applyHardening(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(readHardenSql());
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const pool = createPool(resolveDatabaseUrl());
  try {
    await applyHardening(pool);
    console.log('Ledger hardening applied (append-only triggers on journal_entry_lines, journal_entries, stock_ledger_entries, audit_logs).');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('db:harden failed:', err);
    process.exit(1);
  });
}
