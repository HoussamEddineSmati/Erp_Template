import { Module } from '@nestjs/common';
import { LedgerDomainsModule } from '../ledger-domains.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

@Module({
  imports: [LedgerDomainsModule],
  controllers: [SalesController],
  providers: [SalesService],
  exports: [SalesService],
})
export class SalesModule {}
