import { Module } from '@nestjs/common';
import { AccountingConfigService } from './accounting-config.service';
import { AccountingController } from './accounting.controller';
import { AccountingReportsService } from './accounting-reports.service';
import { AccountsService } from './accounts.service';
import { PostingEngineService } from './posting-engine.service';

@Module({
  controllers: [AccountingController],
  providers: [
    AccountsService,
    AccountingConfigService,
    PostingEngineService,
    AccountingReportsService,
  ],
  exports: [
    AccountsService,
    AccountingConfigService,
    PostingEngineService,
    AccountingReportsService,
  ],
})
export class AccountingModule {}
