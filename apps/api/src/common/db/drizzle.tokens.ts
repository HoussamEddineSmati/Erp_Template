import {
  type DbExecutor,
  type ErpDatabase,
  type ErpTransaction,
  withTransaction,
} from '@erp/database';

export const DRIZZLE_DB = Symbol('DRIZZLE_DB');
export const PG_POOL = Symbol('PG_POOL');

export { withTransaction };
export type { DbExecutor, ErpDatabase, ErpTransaction };
