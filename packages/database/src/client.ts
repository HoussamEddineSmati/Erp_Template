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

export function createPool(connectionStringOrConfig: string | PoolConfig): Pool {
  return typeof connectionStringOrConfig === 'string'
    ? new Pool({ connectionString: connectionStringOrConfig, max: 20 })
    : new Pool({ max: 20, ...connectionStringOrConfig });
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
