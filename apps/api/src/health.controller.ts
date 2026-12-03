import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { sql } from '@erp/database';
import { DRIZZLE_DB, type ErpDatabase } from './common/db/drizzle.tokens';
import { Public } from './common/decorators/public.decorator';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(@Inject(DRIZZLE_DB) private readonly db: ErpDatabase) {}

  @Public()
  @Get()
  async check() {
    let database: 'up' | 'down' = 'up';
    try {
      await this.db.execute(sql`SELECT 1`);
    } catch {
      database = 'down';
    }

    return {
      status: 'ok',
      service: 'erp-api',
      database,
      timestamp: new Date().toISOString(),
    };
  }
}
