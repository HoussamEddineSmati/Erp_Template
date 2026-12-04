import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { createDb, createPool, type ErpDatabase } from '@erp/database';
import { getDatabaseUrl } from '../config/env';
import { DRIZZLE_DB, PG_POOL } from './drizzle.tokens';

type PgPool = ReturnType<typeof createPool>;

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: (): PgPool => {
        // Throws in production when DATABASE_URL is missing (dev default only outside production).
        return createPool(getDatabaseUrl());
      },
    },
    {
      provide: DRIZZLE_DB,
      inject: [PG_POOL],
      useFactory: (pool: PgPool): ErpDatabase => createDb(pool),
    },
  ],
  exports: [PG_POOL, DRIZZLE_DB],
})
export class DrizzleModule implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: PgPool) {}

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
