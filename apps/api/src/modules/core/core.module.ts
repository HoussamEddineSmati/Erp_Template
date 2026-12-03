import { Global, Module } from '@nestjs/common';
import { AttachmentsModule } from './attachments/attachments.module';
import { AuditModule } from './audit/audit.module';
import { CustomFieldsModule } from './custom-fields/custom-fields.module';
import { IamModule } from './iam/iam.module';
import { NotificationsModule } from './notifications/notifications.module';
import { OrgModule } from './org/org.module';
import { PrintingModule } from './printing/printing.module';
import { SequencesModule } from './sequences/sequences.module';
import { WorkflowModule } from './workflow/workflow.module';

@Global()
@Module({
  imports: [
    AuditModule,
    IamModule,
    OrgModule,
    SequencesModule,
    WorkflowModule,
    CustomFieldsModule,
    AttachmentsModule,
    NotificationsModule,
    PrintingModule,
  ],
  exports: [
    AuditModule,
    IamModule,
    OrgModule,
    SequencesModule,
    WorkflowModule,
    CustomFieldsModule,
    AttachmentsModule,
    NotificationsModule,
    PrintingModule,
  ],
})
export class CoreModule {}
