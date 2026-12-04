import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { SequencesModule } from '../sequences/sequences.module';
import { OrgController } from './org.controller';
import { OrgService } from './org.service';

@Module({
  imports: [AuditModule, SequencesModule],
  controllers: [OrgController],
  providers: [OrgService],
  exports: [OrgService],
})
export class OrgModule {}
