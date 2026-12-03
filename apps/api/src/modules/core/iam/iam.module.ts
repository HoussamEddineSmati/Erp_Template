import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthController } from './auth.controller';
import { IamController } from './iam.controller';
import { IamService } from './iam.service';

@Module({
  imports: [AuditModule],
  controllers: [AuthController, IamController],
  providers: [IamService],
  exports: [IamService],
})
export class IamModule {}
