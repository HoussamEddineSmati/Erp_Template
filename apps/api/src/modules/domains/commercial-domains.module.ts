import { Module } from '@nestjs/common';
import { PurchasingModule } from './purchasing/purchasing.module';
import { SalesModule } from './sales/sales.module';
import { TreasuryModule } from './treasury/treasury.module';

@Module({
  imports: [SalesModule, PurchasingModule, TreasuryModule],
  exports: [SalesModule, PurchasingModule, TreasuryModule],
})
export class CommercialDomainsModule {}
