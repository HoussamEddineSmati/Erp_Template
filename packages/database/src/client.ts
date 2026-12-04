import { Pool, type PoolConfig } from 'pg';
import {
  drizzle,
  type NodePgDatabase,
  type NodePgQueryResultHKT,
} from 'drizzle-orm/node-postgres';
import type { PgTransaction } from 'drizzle-orm/pg-core';
import type { ExtractTablesWithRelations } from 'drizzle-orm';
import * as schema from './schema';

export type ErpSchema = typeof schema;
export type ErpDatabase = NodePgDatabase<ErpSchema> & { $client: Pool };
export type ErpTransaction = PgTransaction<
  NodePgQueryResultHKT,
  ErpSchema,
  ExtractTablesWithRelations<ErpSchema>
>;
export type DbExecutor = ErpDatabase | ErpTransaction;

export interface PoolOptions {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
  /** Per-statement timeout in ms (0 / undefined = disabled). Also settable via PG_STATEMENT_TIMEOUT_MS. */
  statementTimeoutMs?: number;
}

function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') {
    return undefined;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

export function resolvePoolConfig(
  base: PoolConfig = {},
  options: PoolOptions = {},
): PoolConfig {
  const statementTimeout =
    options.statementTimeoutMs ?? envInt('PG_STATEMENT_TIMEOUT_MS');
  return {
    max: options.max ?? envInt('PG_POOL_MAX') ?? 20,
    idleTimeoutMillis:
      options.idleTimeoutMillis ?? envInt('PG_IDLE_TIMEOUT_MS') ?? 30_000,
    connectionTimeoutMillis:
      options.connectionTimeoutMillis ??
      envInt('PG_CONNECTION_TIMEOUT_MS') ??
      10_000,
    ...(statementTimeout && statementTimeout > 0
      ? { statement_timeout: statementTimeout }
      : {}),
    ...base,
  };
}

export function createPool(
  connectionStringOrConfig: string | PoolConfig,
  options: PoolOptions = {},
): Pool {
  const base: PoolConfig =
    typeof connectionStringOrConfig === 'string'
      ? { connectionString: connectionStringOrConfig }
      : connectionStringOrConfig;
  const pool = new Pool(resolvePoolConfig(base, options));
  // Idle clients can emit errors (e.g. server restart / network drop). Without a listener Node
  // treats it as an uncaught 'error' event and kills the process.
  pool.on('error', (err) => {
    // eslint-disable-next-line no-console
    console.error('[pg-pool] idle client error:', err.message);
  });
  return pool;
}

export function createDb(pool: Pool): ErpDatabase {
  return drizzle(pool, { schema });
}

export async function withTransaction<T>(
  db: ErpDatabase,
  fn: (tx: ErpTransaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => fn(tx));
}
