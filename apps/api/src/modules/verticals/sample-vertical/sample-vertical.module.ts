import { Module } from '@nestjs/common';
import { LedgerDomainsModule } from '../../domains/ledger-domains.module';
import { SampleVerticalController } from './sample-vertical.controller';
import { SampleVerticalService } from './sample-vertical.service';

@Module({
  imports: [LedgerDomainsModule],
  controllers: [SampleVerticalController],
  providers: [SampleVerticalService],
  exports: [SampleVerticalService],
})
export class SampleVerticalModule {}
