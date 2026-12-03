import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { SequencesController } from './sequences.controller';
import { SequenceService } from './sequences.service';

@Module({
  imports: [AuditModule],
  controllers: [SequencesController],
  providers: [SequenceService],
  exports: [SequenceService],
})
export class SequencesModule {}
