import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AttachmentsController } from './attachments.controller';
import { AttachmentsService } from './attachments.service';
import { LocalFsStorageProvider } from './local-fs-storage.provider';
import { S3MinioStorageProvider } from './s3-minio-storage.provider';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from './storage-provider.interface';

@Module({
  imports: [AuditModule],
  controllers: [AttachmentsController],
  providers: [
    {
      provide: LocalFsStorageProvider,
      useFactory: () => new LocalFsStorageProvider(),
    },
    {
      provide: STORAGE_PROVIDER,
      inject: [LocalFsStorageProvider],
      // Only build the S3 client when the s3 driver is selected.
      useFactory: (localFs: LocalFsStorageProvider): StorageProvider => {
        const driver = (process.env.STORAGE_DRIVER ?? 'local').toLowerCase();
        return driver === 's3' ? new S3MinioStorageProvider() : localFs;
      },
    },
    AttachmentsService,
  ],
  exports: [AttachmentsService, STORAGE_PROVIDER],
})
export class AttachmentsModule {}
