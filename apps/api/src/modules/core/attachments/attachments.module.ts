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
    S3MinioStorageProvider,
    {
      provide: STORAGE_PROVIDER,
      inject: [LocalFsStorageProvider, S3MinioStorageProvider],
      useFactory: (
        localFs: LocalFsStorageProvider,
        s3Minio: S3MinioStorageProvider,
      ): StorageProvider => {
        const driver = (process.env.STORAGE_DRIVER ?? 'local').toLowerCase();
        return driver === 's3' ? s3Minio : localFs;
      },
    },
    AttachmentsService,
  ],
  exports: [AttachmentsService, STORAGE_PROVIDER],
})
export class AttachmentsModule {}
