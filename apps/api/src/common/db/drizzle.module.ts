import { Global, Inject, Module, type OnModuleDestroy } from '@nestjs/common';
import { createDb, createPool, type ErpDatabase } from '@erp/database';
import { DRIZZLE_DB, PG_POOL } from './drizzle.tokens';

type PgPool = ReturnType<typeof createPool>;

const DEFAULT_DATABASE_URL =
  'postgresql://erp:erp_dev_password@localhost:5432/erp_db';

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: (): PgPool => {
        const databaseUrl = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL;
        return createPool(databaseUrl);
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
