import { Module } from '@nestjs/common';
import { SampleVerticalModule } from './sample-vertical/sample-vertical.module';

@Module({
  imports: [SampleVerticalModule],
  exports: [SampleVerticalModule],
})
export class VerticalsModule {}
