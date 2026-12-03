import { Module } from '@nestjs/common';
import { AccountingModule } from './accounting/accounting.module';
import { InventoryModule } from './inventory/inventory.module';
import { MasterDataModule } from './master-data/master-data.module';

@Module({
  imports: [MasterDataModule, InventoryModule, AccountingModule],
  exports: [MasterDataModule, InventoryModule, AccountingModule],
})
export class LedgerDomainsModule {}
