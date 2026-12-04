import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { MasterDataModule } from '../master-data/master-data.module';
import { InventoryController } from './inventory.controller';
import { StockLedgerService } from './stock-ledger.service';
import { WarehousesService } from './warehouses.service';

@Module({
  imports: [MasterDataModule, AccountingModule],
  controllers: [InventoryController],
  providers: [WarehousesService, StockLedgerService],
  exports: [WarehousesService, StockLedgerService],
})
export class InventoryModule {}
