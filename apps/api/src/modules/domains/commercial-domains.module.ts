import { Module } from '@nestjs/common';
import { DashboardModule } from './dashboard/dashboard.module';
import { PurchasingModule } from './purchasing/purchasing.module';
import { SalesModule } from './sales/sales.module';
import { TreasuryModule } from './treasury/treasury.module';

@Module({
  imports: [SalesModule, PurchasingModule, TreasuryModule, DashboardModule],
  exports: [SalesModule, PurchasingModule, TreasuryModule, DashboardModule],
})
export class CommercialDomainsModule {}
